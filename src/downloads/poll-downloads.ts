import { DOWNLOAD_STATE, type DownloadState } from "../db/schema.ts";
import { ensureCoverArt } from "../library/cover-art.ts";
import { ensureFileTags } from "../library/file-tags.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { SlskdError } from "../slskd/client.ts";
import type { SlskdBatch, SlskdTransfer } from "../slskd/types.ts";
import { autoRetryFailedReleases } from "./auto-retry.ts";
import type { DownloadDeps } from "./deps.ts";
import { transferTimeoutsOf } from "../settings/transfer-settings.ts";
import { nextProgressChangedAt, nextSpeedBps, DEFAULT_TRANSFER_TIMEOUTS, staleReasonOf } from "./transfer-progress.ts";
import { mapTransferState, type MappedTransfer } from "./transfer-state.ts";
import { batch404ShouldFail, clearBatch404 } from "./batch-404-debounce.ts";
import { coverCompletedRows } from "./reconcile-completed.ts";
import { coverFailedRows, removeSupersededFiles, resolveHedgePairs, startHedges } from "./hedge-downloads.ts";
import { recordQueueExpiry } from "./peer-memory.ts";
import { settleRelease } from "./settle-release.ts";
import { failOverRelease } from "./switch-candidate.ts";
import { telemetryFor, type Telemetry } from "./telemetry-store.ts";

type PendingRow = {
  id: number;
  release_id: number;
  state: DownloadState;
  remote_filename: string;
  username: string;
  transfer_id: string | null;
  slskd_batch_id: string;
};

const nowIso = (): string => new Date().toISOString();

const fileNameOf = (row: PendingRow): string => row.remote_filename.split(/[\\/]/).pop() ?? row.remote_filename;

// Logs a file only when its state changes, so a poll every few seconds adds no lines.
const logFileChange = (deps: DownloadDeps, row: PendingRow, next: DownloadState, message: string | null): void => {
  if (next === row.state) return;
  const scope = "download";
  if (next === DOWNLOAD_STATE.downloading) {
    logActivity(deps.db, { level: "info", scope, releaseId: row.release_id, message: `Downloading ${fileNameOf(row)}` });
  } else if (next === DOWNLOAD_STATE.completed) {
    logActivity(deps.db, { level: "info", scope, releaseId: row.release_id, message: `Finished ${fileNameOf(row)}` });
  } else if (next === DOWNLOAD_STATE.failed) {
    logActivity(deps.db, {
      level: "error",
      scope,
      releaseId: row.release_id,
      message: `${fileNameOf(row)} did not arrive. ${message ?? "The transfer stopped without saying why."}`,
    });
  }
};

const setRowState = (deps: DownloadDeps, row: PendingRow, state: DownloadState, message: string | null): void => {
  if (state === row.state) return;
  deps.db
    .prepare("UPDATE downloads SET state = ?, error_message = ?, updated_at = ? WHERE id = ?")
    .run(state, message, nowIso(), row.id);
  emitChange({ kind: "release", releaseId: row.release_id });
  logFileChange(deps, row, state, message);
};

// slskd's progress for one file, measured against the previous sample. Speed needs two samples, and finished files have no speed.
const sampleOf = (
  row: PendingRow,
  transfer: SlskdTransfer,
  mapped: MappedTransfer,
  previous: Telemetry | null,
  now: Date,
): Telemetry => {
  const finished = mapped.state === DOWNLOAD_STATE.completed || mapped.state === DOWNLOAD_STATE.failed;
  const speedBps = finished
    ? null
    : nextSpeedBps(
        {
          bytesTransferred: previous?.bytesTransferred ?? null,
          sampledAt: previous?.progressSampledAt ?? null,
          speedBps: previous?.speedBps ?? null,
        },
        transfer.bytesTransferred,
        now,
      );
  const changedAt = nextProgressChangedAt(
    {
      state: row.state,
      bytesTransferred: previous?.bytesTransferred ?? null,
      changedAt: previous?.progressChangedAt ?? null,
    },
    mapped.state,
    transfer.bytesTransferred,
    now,
  );
  return {
    batchId: row.slskd_batch_id,
    bytesTransferred: transfer.bytesTransferred,
    percentComplete: transfer.percentComplete,
    speedBps,
    progressSampledAt: now.toISOString(),
    slskdState: transfer.state,
    progressChangedAt: changedAt,
  };
};

// Moves downloads that were queued but never accepted by slskd (the server stopped mid-submit) to failed.
// Their releases are settled by the next poll, which lets the user retry them.
export const markInterruptedDownloads = (deps: DownloadDeps): number => {
  const failed = deps.db
    .prepare(
      `UPDATE downloads SET state = 'failed', error_message = ?, updated_at = ?
       WHERE state = 'queued' AND slskd_batch_id IS NULL
       RETURNING release_id`,
    )
    .all("The app stopped before this track started. Retry.", nowIso()) as { release_id: number }[];
  const count = failed.length;
  for (const releaseId of new Set(failed.map((row) => row.release_id))) {
    emitChange({ kind: "release", releaseId });
  }
  if (count > 0) {
    logActivity(deps.db, {
      level: "warn",
      scope: "download",
      releaseId: null,
      message: `Restart: ${count} files were not yet accepted by slskd and are marked failed. Retry them.`,
    });
  }
  return count;
};

// Every file slskd has accepted that is still queued or transferring.
const pendingRows = (deps: DownloadDeps): PendingRow[] =>
  deps.db
    .prepare(
      `SELECT d.id, d.release_id, d.state, cf.remote_filename, c.peer_username AS username, d.transfer_id,
              d.slskd_batch_id
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE d.state IN ('queued', 'downloading') AND d.slskd_batch_id IS NOT NULL
       ORDER BY d.id`,
    )
    .all() as PendingRow[];

// Gives up on a file that has stopped: stalled while downloading, or still queued at the peer for too long.
// It is cancelled in slskd first, so the peer stops holding it. A file that cannot be cancelled is tried again next poll.
// The stall clock lives in Redis. If Redis cannot be reached, nothing is given up (the clock is paused).
const expireStaleTransfers = async (deps: DownloadDeps): Promise<void> => {
  const timeouts = deps.timeouts ?? transferTimeoutsOf(deps.db);
  const now = new Date();
  const rows = pendingRows(deps);
  const samples = await deps.telemetry.read(rows.map((row) => row.id));
  if (samples === null) return;
  for (const row of rows) {
    const sample = telemetryFor(samples, row.id, row.slskd_batch_id);
    const reason = staleReasonOf(row.state, sample?.progressChangedAt ?? null, now, timeouts);
    if (reason === null) continue;
    try {
      if (row.transfer_id !== null) await deps.client.cancelTransfer(row.username, row.transfer_id);
    } catch (error) {
      // A transfer slskd no longer knows is already gone. Any other error leaves the file for the next poll.
      if (!(error instanceof SlskdError && error.status === 404)) continue;
    }
    setRowState(deps, row, DOWNLOAD_STATE.failed, reason);
    // Only a file that waited too long in a peer's queue counts against that peer. A stall does not.
    if (row.state === DOWNLOAD_STATE.queued) {
      recordQueueExpiry(deps.db, { username: row.username, releaseId: row.release_id, downloadId: row.id, now });
    }
  }
};

// Set by a poll that could not reach Redis. The first poll that can reach it restarts every clock, so an outage is never counted as idle time.
let pausedLastPoll = false;

// Reads slskd's batch state for every pending download and updates the rows. Stale files are given up. Then each
// release still in progress is settled, and a failed one moves its failed files to other sources.
export type PollDownloadsOptions = {
  // While a configured folder cannot be read, slskd state still updates but nothing on disk is judged missing.
  pathsOffline?: boolean;
};

// A batch that slskd no longer knows fails its rows. If slskd is unreachable, the rows stay as they are and the next poll tries again.
// Row states always update. Progress is written to Redis only when Redis is reachable.
export const pollDownloads = async (deps: DownloadDeps, options: PollDownloadsOptions = {}): Promise<void> => {
  const pathsOffline = options.pathsOffline === true;
  const rows = pendingRows(deps);
  // Null when Redis cannot be reached. Then the rows keep their progress and no sample is written.
  const samples = await deps.telemetry.read(rows.map((row) => row.id));
  // Samples from before an outage are not a fair baseline, so the first poll after one starts each clock fresh.
  const resumed = pausedLastPoll && samples !== null;
  pausedLastPoll = samples === null;
  const written = new Map<number, Telemetry>();
  const byBatch = new Map<string, PendingRow[]>();
  for (const row of rows) {
    const batchRows = byBatch.get(row.slskd_batch_id) ?? [];
    batchRows.push(row);
    byBatch.set(row.slskd_batch_id, batchRows);
  }

  for (const [batchId, batchRows] of byBatch) {
    let batch: SlskdBatch;
    try {
      batch = await deps.client.getBatch(batchId);
    } catch (error) {
      if (error instanceof SlskdError && error.status === 404) {
        if (batch404ShouldFail(batchId)) {
          for (const row of batchRows) {
            setRowState(deps, row, DOWNLOAD_STATE.failed, "This transfer was lost. Retry.");
          }
          clearBatch404(batchId);
        }
      }
      continue;
    }

    clearBatch404(batchId);
    const transfers = new Map(batch.transfers.map((transfer) => [transfer.id, transfer]));
    for (const row of batchRows) {
      const transfer = row.transfer_id === null ? undefined : transfers.get(row.transfer_id);
      if (transfer === undefined) {
        setRowState(deps, row, DOWNLOAD_STATE.failed, "This transfer was lost. Retry.");
        continue;
      }
      const mapped = mapTransferState(transfer);
      setRowState(deps, row, mapped.state, mapped.message);
      if (samples !== null) {
        const previous = resumed ? null : telemetryFor(samples, row.id, row.slskd_batch_id);
        written.set(row.id, sampleOf(row, transfer, mapped, previous, new Date()));
      }
    }
  }

  await deps.telemetry.write(written);
  await expireStaleTransfers(deps);
  if (!pathsOffline) {
    await resolveHedgePairs(deps);
    await removeSupersededFiles(deps);
    coverFailedRows(deps);
    const healedReleases = coverCompletedRows(deps);
    for (const releaseId of healedReleases) {
      const row = deps.db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as
        | { status: string }
        | undefined;
      if (row?.status === "failed") await settleRelease(deps, releaseId);
    }
    await startHedges(deps);
  }

  if (pathsOffline) return;

  const inProgress = deps.db
    .prepare("SELECT release_id FROM releases WHERE status IN ('queued', 'downloading')")
    .all() as { release_id: number }[];
  for (const release of inProgress) {
    await settleRelease(deps, release.release_id);
    await failOverRelease(deps, release.release_id);
    // A release that just finished gets its cover inside the audio files. Not awaited: ffmpeg copies each file,
    // and art is a nicety rather than a reason to hold up the poll.
    const settled = deps.db
      .prepare("SELECT status FROM releases WHERE release_id = ?")
      .get(release.release_id) as { status: string } | undefined;
    if (settled?.status === "downloaded") {
      void ensureCoverArt(deps.db, release.release_id, fetch, deps.libraryDir).catch(() => false);
      void ensureFileTags(deps.db, release.release_id, deps.libraryDir).catch(() => false);
    }
  }
};
