import { DOWNLOAD_STATE, type DownloadState } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { SlskdError } from "../slskd/client.ts";
import type { SlskdBatch, SlskdTransfer } from "../slskd/types.ts";
import type { DownloadDeps } from "./deps.ts";
import { nextProgressChangedAt, nextSpeedBps, DEFAULT_TRANSFER_TIMEOUTS, staleReasonOf } from "./transfer-progress.ts";
import { mapTransferState, type MappedTransfer } from "./transfer-state.ts";
import { settleRelease } from "./settle-release.ts";
import { failOverRelease } from "./switch-candidate.ts";

type PendingRow = {
  id: number;
  release_id: number;
  state: DownloadState;
  remote_filename: string;
  username: string;
  transfer_id: string | null;
  slskd_batch_id: string;
  bytes_transferred: number | null;
  speed_bps: number | null;
  progress_sampled_at: string | null;
  progress_changed_at: string | null;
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
      message: `Failed ${fileNameOf(row)}: ${message ?? "unknown error"}`,
    });
  }
};

const setRowState = (deps: DownloadDeps, row: PendingRow, state: DownloadState, message: string | null): void => {
  deps.db
    .prepare("UPDATE downloads SET state = ?, error_message = ?, updated_at = ? WHERE id = ?")
    .run(state, message, nowIso(), row.id);
  emitChange({ kind: "release", releaseId: row.release_id });
  logFileChange(deps, row, state, message);
};

// Records slskd's state and progress for one file. Speed is measured against the previous poll.
// Finished files have no speed.
const setTransferRow = (deps: DownloadDeps, row: PendingRow, transfer: SlskdTransfer, mapped: MappedTransfer): void => {
  const now = new Date();
  const finished = mapped.state === DOWNLOAD_STATE.completed || mapped.state === DOWNLOAD_STATE.failed;
  const speedBps = finished
    ? null
    : nextSpeedBps(
        { bytesTransferred: row.bytes_transferred, sampledAt: row.progress_sampled_at, speedBps: row.speed_bps },
        transfer.bytesTransferred,
        now,
      );
  const changedAt = nextProgressChangedAt(
    { state: row.state, bytesTransferred: row.bytes_transferred, changedAt: row.progress_changed_at },
    mapped.state,
    transfer.bytesTransferred,
    now,
  );
  deps.db
    .prepare(
      `UPDATE downloads SET state = ?, error_message = ?, bytes_transferred = ?, percent_complete = ?,
              speed_bps = ?, progress_sampled_at = ?, progress_changed_at = ?, slskd_state = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      mapped.state,
      mapped.message,
      transfer.bytesTransferred,
      transfer.percentComplete,
      speedBps,
      now.toISOString(),
      changedAt,
      transfer.state,
      now.toISOString(),
      row.id,
    );
  emitChange({ kind: "release", releaseId: row.release_id });
  logFileChange(deps, row, mapped.state, mapped.message);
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
    .all("Interrupted before slskd accepted it. Retry.", nowIso()) as { release_id: number }[];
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
              d.slskd_batch_id, d.bytes_transferred, d.speed_bps, d.progress_sampled_at, d.progress_changed_at
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE d.state IN ('queued', 'downloading') AND d.slskd_batch_id IS NOT NULL
       ORDER BY d.id`,
    )
    .all() as PendingRow[];

// Gives up on a file that has stopped: stalled while downloading, or still queued at the peer for too long.
// It is cancelled in slskd first, so the peer stops holding it. A file that cannot be cancelled is tried again next poll.
const expireStaleTransfers = async (deps: DownloadDeps): Promise<void> => {
  const timeouts = deps.timeouts ?? DEFAULT_TRANSFER_TIMEOUTS;
  const now = new Date();
  for (const row of pendingRows(deps)) {
    const reason = staleReasonOf(row.state, row.progress_changed_at, now, timeouts);
    if (reason === null) continue;
    try {
      if (row.transfer_id !== null) await deps.client.cancelTransfer(row.username, row.transfer_id);
    } catch (error) {
      // A transfer slskd no longer knows is already gone. Any other error leaves the file for the next poll.
      if (!(error instanceof SlskdError && error.status === 404)) continue;
    }
    setRowState(deps, row, DOWNLOAD_STATE.failed, reason);
  }
};

// Reads slskd's batch state for every pending download and updates the rows. Stale files are given up. Then each
// release still in progress is settled, and a failed one moves its failed files to other sources.
// A batch that slskd no longer knows fails its rows. If slskd is unreachable, the rows stay as they are and the next poll tries again.
export const pollDownloads = async (deps: DownloadDeps): Promise<void> => {
  const byBatch = new Map<string, PendingRow[]>();
  for (const row of pendingRows(deps)) {
    const rows = byBatch.get(row.slskd_batch_id) ?? [];
    rows.push(row);
    byBatch.set(row.slskd_batch_id, rows);
  }

  for (const [batchId, rows] of byBatch) {
    let batch: SlskdBatch;
    try {
      batch = await deps.client.getBatch(batchId);
    } catch (error) {
      if (error instanceof SlskdError && error.status === 404) {
        for (const row of rows) setRowState(deps, row, DOWNLOAD_STATE.failed, "slskd no longer has this transfer. Retry.");
      }
      continue;
    }

    const transfers = new Map(batch.transfers.map((transfer) => [transfer.id, transfer]));
    for (const row of rows) {
      const transfer = row.transfer_id === null ? undefined : transfers.get(row.transfer_id);
      if (transfer === undefined) {
        setRowState(deps, row, DOWNLOAD_STATE.failed, "slskd no longer has this transfer. Retry.");
        continue;
      }
      setTransferRow(deps, row, transfer, mapTransferState(transfer));
    }
  }

  await expireStaleTransfers(deps);

  const inProgress = deps.db
    .prepare("SELECT release_id FROM releases WHERE status IN ('queued', 'downloading')")
    .all() as { release_id: number }[];
  for (const release of inProgress) {
    settleRelease(deps, release.release_id);
    await failOverRelease(deps, release.release_id);
  }
};
