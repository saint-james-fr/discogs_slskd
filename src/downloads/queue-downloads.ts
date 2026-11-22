import { randomUUID } from "node:crypto";

import { DOWNLOAD_STATE, RELEASE_STATUS } from "../db/schema.ts";
import { withTransaction } from "../db/transaction.ts";
import { filedTracksOf } from "../library/album-coverage.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { latestCompletedSearchId, recentCompletedSearchIds } from "../search/latest-search.ts";
import { SlskdError } from "../slskd/client.ts";
import type { EnqueueBatchRequest, EnqueueBatchResponse, SlskdBatch } from "../slskd/types.ts";
import type { DownloadDeps } from "./deps.ts";
import {
  formatMinutes,
  isOfflineError,
  isOfflineMessage,
  offlineErrorMessage,
  skipOfflinePeer,
  skippedPeersAmong,
} from "./offline-peers.ts";
import { settleRelease } from "./settle-release.ts";
import { sleep } from "./sleep.ts";
import { mapTransferState } from "./transfer-state.ts";

// An error with an HTTP status, so the API layer can map it directly.
export class DownloadError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export type QueueInput = {
  candidateId: number;
  // Omit to queue the whole folder. Give file ids to queue individual tracks.
  fileIds?: number[];
};

// One track of a mixed download: the file, and the candidate holding it.
export type MixPickInput = { candidateId: number; fileId: number };

export type QueueResult = {
  queued: number;
  failed: number;
};

type FileToSubmit = {
  id: number;
  remoteFilename: string;
  size: number;
};

const baseNameOf = (remoteFilename: string): string => remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;

type FailedRow = { id: number; remote_filename: string; size: number; peer_username: string; staging_dir: string | null };

const toFileToSubmit = (row: FailedRow): FileToSubmit => ({ id: row.id, remoteFilename: row.remote_filename, size: row.size });

// A finished release can take another source; its files stay in the library. A failed one can be replaced: picks
// a user made from the resolution dialog are not retried by automatic failover alone.
const QUEUEABLE_STATUSES: readonly string[] = [
  RELEASE_STATUS.candidates_found,
  RELEASE_STATUS.downloaded,
  RELEASE_STATUS.failed,
];

// Each submitted batch writes to its own staging folder, so the file names of different batches never collide.
const stagingDirFor = (releaseId: number, batchId: string): string => `release-${releaseId}/${batchId}`;

// How long a "peer is skipped" retry note is remembered per release and peer. Long enough to cover a poll burst
// and a user retry, short enough that the next one still says something new. See the call site.
const SKIPPED_PEER_LOG_WINDOW_MS = 10 * 60_000;
const skippedPeerLoggedAt = new Map<string, number>();

export const requireReleaseStatus = (deps: DownloadDeps, releaseId: number): { status: string } => {
  const row = deps.db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as
    | { status: string }
    | undefined;
  if (row === undefined) {
    throw new DownloadError("That release is not in your collection.", 404);
  }
  return row;
};

// slskd answers a request it is busy with after its own 5 s wait, so an enqueue can fail even when slskd took it.
// A failed request is retried only after checking that slskd does not already hold the batch.
const ENQUEUE_ATTEMPTS = 3;
const ENQUEUE_BACKOFF_MS = 500;

const isRetryableEnqueueError = (error: unknown): boolean =>
  !(error instanceof SlskdError) || error.status === null || error.status >= 500 || error.status === 429;

// The batch slskd holds under this id, or null when slskd does not have it or cannot be asked.
const findAcceptedBatch = async (deps: DownloadDeps, batchId: string): Promise<SlskdBatch | null> => {
  try {
    return await deps.client.getBatch(batchId);
  } catch {
    return null;
  }
};

const enqueueWithRecovery = async (deps: DownloadDeps, request: EnqueueBatchRequest): Promise<EnqueueBatchResponse> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await deps.client.enqueueBatch(request);
    } catch (error) {
      const accepted = await findAcceptedBatch(deps, request.id);
      if (accepted !== null) return { batch: accepted, failures: null };
      if (!isRetryableEnqueueError(error) || attempt >= ENQUEUE_ATTEMPTS) throw error;
      await sleep(ENQUEUE_BACKOFF_MS * attempt);
    }
  }
};

// Records what slskd did with each file of a batch. A file slskd did not take, or rejected, is marked failed with the reason.
// Returns true when slskd refused a file because the peer is offline, so the caller can skip the peer.
const recordBatchResponse = (
  deps: DownloadDeps,
  releaseId: number,
  username: string,
  files: FileToSubmit[],
  batchId: string,
  response: Pick<EnqueueBatchResponse, "batch" | "failures">,
): boolean => {
  const { db } = deps;
  const now = new Date().toISOString();
  const transfers = new Map(response.batch.transfers.map((transfer) => [transfer.filename, transfer]));
  const rejections = new Map(
    (response.failures ?? []).map((failure) => [failure.filename ?? "", failure.message ?? "rejected by slskd"]),
  );

  let accepted = 0;
  let offline = false;
  for (const file of files) {
    const transfer = transfers.get(file.remoteFilename);
    const rejection = rejections.get(file.remoteFilename);
    if (transfer !== undefined && rejection === undefined) {
      accepted += 1;
      db.prepare(
        "UPDATE downloads SET state = 'queued', transfer_id = ?, slskd_batch_id = ?, error_message = NULL, updated_at = ? WHERE id = ?",
      ).run(transfer.id, batchId, now, file.id);
    } else {
      const refusedAsOffline = rejection !== undefined && isOfflineMessage(rejection);
      offline = offline || refusedAsOffline;
      const reason = refusedAsOffline
        ? offlineErrorMessage(username)
        : (rejection ?? `${username} did not accept ${baseNameOf(file.remoteFilename)}`);
      db.prepare(
        "UPDATE downloads SET state = 'failed', slskd_batch_id = ?, error_message = ?, updated_at = ? WHERE id = ?",
      ).run(batchId, reason, now, file.id);
      logActivity(db, {
        level: "warn",
        scope: "download",
        releaseId,
        message: `Not accepted by slskd: ${baseNameOf(file.remoteFilename)} (${reason})`,
      });
    }
  }
  emitChange({ kind: "release", releaseId });
  logActivity(db, {
    level: accepted === files.length ? "info" : "warn",
    scope: "download",
    releaseId,
    message: `Sent ${accepted} of ${files.length} files to ${username}`,
  });
  return offline;
};

// Sends the files to slskd as one batch and records the result on each row. A file slskd rejects is
// marked failed with its reason. The release status is then settled from the rows.
const submitFiles = async (
  deps: DownloadDeps,
  releaseId: number,
  username: string,
  files: FileToSubmit[],
  batchId: string,
  stagingDir: string,
): Promise<void> => {
  const { db } = deps;

  try {
    const response = await enqueueWithRecovery(deps, {
      id: batchId,
      username,
      files: files.map((file) => ({ filename: file.remoteFilename, size: file.size })),
      options: { destination: stagingDir, externalId: `release-${releaseId}` },
    });
    if (recordBatchResponse(deps, releaseId, username, files, batchId, response)) {
      await skipOfflinePeer(deps, username);
    }
  } catch (error) {
    const now = new Date().toISOString();
    const message = error instanceof Error ? error.message : "Unknown error";
    const offline = isOfflineError(error);
    // The underlying message names internals, so it goes to the log, not to the release row.
    const reason = offline ? offlineErrorMessage(username) : "Could not reach Soulseek";
    for (const file of files) {
      db.prepare("UPDATE downloads SET state = 'failed', error_message = ?, updated_at = ? WHERE id = ?").run(
        reason,
        now,
        file.id,
      );
    }
    if (offline) {
      await skipOfflinePeer(deps, username);
      logActivity(db, {
        level: "warn",
        scope: "download",
        releaseId,
        message: `${username} appears to be offline, ${files.length} ${files.length === 1 ? "file" : "files"} not sent`,
      });
    } else {
      logActivity(db, {
        level: "error",
        scope: "download",
        releaseId,
        message: `slskd unreachable, ${files.length} files not sent: ${message}`,
      });
    }
  }

  emitChange({ kind: "release", releaseId });
  await settleRelease(deps, releaseId);
};

// Queues a mixed download: one track from each of possibly several candidates. Each candidate gets its own batch,
// because slskd takes one peer at a time. The first batch clears the release's earlier rows, exactly as picking a
// whole folder does, so a mix replaces a previous choice rather than adding to it.
export type QueueMixOptions = {
  partial?: boolean;
  wantedPositions?: readonly string[];
};

export const queueMix = async (
  deps: DownloadDeps,
  releaseId: number,
  picks: readonly MixPickInput[],
  options: QueueMixOptions = {},
): Promise<QueueResult> => {
  const { db } = deps;
  const release = requireReleaseStatus(deps, releaseId);
  if (!QUEUEABLE_STATUSES.includes(release.status)) {
    throw new DownloadError(
      `This release is ${release.status}. Only releases with candidates or a finished download can be queued.`,
      409,
    );
  }
  if (picks.length === 0) {
    throw new DownloadError("Pick at least one track.", 400);
  }

  // Gap-fill picks can reference files from an older per-track hunt after a newer album hunt (see gapMixContextOf).
  const searchIds = recentCompletedSearchIds(db, releaseId);
  const fileRows =
    searchIds.length === 0
      ? []
      : (db
          .prepare(
            `SELECT cf.id, cf.remote_filename, cf.size, cf.candidate_id, c.peer_username
             FROM candidate_files cf
             JOIN candidates c ON c.id = cf.candidate_id
             WHERE c.release_id = ? AND c.search_id IN (${searchIds.map(() => "?").join(",")})`,
          )
          .all(releaseId, ...searchIds) as {
          id: number;
          remote_filename: string;
          size: number;
          candidate_id: number;
          peer_username: string;
        }[]);
  const fileById = new Map(fileRows.map((row) => [row.id, row]));

  // A pick is an explicit choice and is honoured. The one exception is a file whose tracklist position the library
  // already covers *while the release is still being assembled*: that download would only refile a copy. A release
  // already in the library is the user asking for another source, so its picks are kept. A `partial` mix comes from
  // the gap plan and already excludes covered positions, so in practice this catches a stale dialog.
  const addingSecondSource = requireReleaseStatus(deps, releaseId).status === RELEASE_STATUS.downloaded;
  const { alreadyFiled } = addingSecondSource
    ? { alreadyFiled: [] as string[] }
    : skipFiledTracks(
        deps,
        releaseId,
        picks.flatMap((pick) => {
          const file = fileById.get(pick.fileId);
          return file === undefined ? [] : [{ id: file.id, remote_filename: file.remote_filename, size: file.size }];
        }),
      );
  const filedNames = new Set(alreadyFiled);
  const keptPicks =
    filedNames.size === 0 ? picks : picks.filter((pick) => !filedNames.has(fileById.get(pick.fileId)?.remote_filename ?? ""));
  if (keptPicks.length === 0) {
    throw new DownloadError("Every track picked is already in your library, so nothing was downloaded.", 409);
  }
  if (keptPicks.length < picks.length) noteSkippedTracks(deps, releaseId, alreadyFiled);

  const byCandidate = new Map<number, { id: number; remote_filename: string; size: number }[]>();
  const peerOf = new Map<number, string>();
  for (const pick of keptPicks) {
    const file = fileById.get(pick.fileId);
    if (file === undefined || file.candidate_id !== pick.candidateId) {
      throw new DownloadError("Each track must come from the source it was picked from.", 400);
    }
    const files = byCandidate.get(file.candidate_id) ?? [];
    files.push({ id: file.id, remote_filename: file.remote_filename, size: file.size });
    byCandidate.set(file.candidate_id, files);
    peerOf.set(file.candidate_id, file.peer_username);
  }

  // slskd rejects a whole batch when a filename appears twice, and the other peers are sent afterwards.
  // The repeated name is already known here, so refuse before the first request leaves.
  for (const [candidateId, files] of byCandidate) {
    const seen = new Set<string>();
    for (const file of files) {
      if (!seen.has(file.remote_filename)) {
        seen.add(file.remote_filename);
        continue;
      }
      throw new DownloadError(
        `Not sent: ${peerOf.get(candidateId)} would be refused because ${baseNameOf(file.remote_filename)} is listed twice.`,
        400,
      );
    }
  }

  let first = true;
  for (const [candidateId, files] of byCandidate) {
    await startDownload(
      deps,
      releaseId,
      { id: candidateId, peer_username: peerOf.get(candidateId) ?? "" },
      files,
      first ? "all" : [],
    );
    first = false;
  }
  // No single folder is "the chosen source" when a release is assembled from several. is_chosen is one column,
  // so it is cleared rather than left on whichever candidate happened to be queued last.
  if (byCandidate.size > 1) {
    db.prepare("UPDATE candidates SET is_chosen = 0 WHERE release_id = ?").run(releaseId);
    emitChange({ kind: "release", releaseId });
  }
  if (options.partial === true) {
    const now = new Date().toISOString();
    const wantedJson =
      options.wantedPositions !== undefined && options.wantedPositions.length > 0
        ? JSON.stringify([...options.wantedPositions])
        : null;
    db
      .prepare(
        `UPDATE releases SET partial_mix_at = ?, incomplete_album_dismissed_at = NULL,
         partial_mix_wanted_positions = ?, updated_at = ? WHERE release_id = ?`,
      )
      .run(now, wantedJson, now, releaseId);
    emitChange({ kind: "release", releaseId });
  }
  return summarize(deps, releaseId);
};

// A file the library already covers is not asked for again. Only decidable with a stored tracklist: without one
// there is nothing to judge a file against, so the whole folder is kept rather than guessed at. Returns the files
// to send, and the names left out, so the caller can say what it skipped instead of silently sending less.
const skipFiledTracks = (
  deps: DownloadDeps,
  releaseId: number,
  files: { id: number; remote_filename: string; size: number }[],
): { send: { id: number; remote_filename: string; size: number }[]; alreadyFiled: string[] } => {
  const verdict = filedTracksOf(
    deps.db,
    releaseId,
    files.map((file) => file.remote_filename),
  );
  if (verdict === null) return { send: files, alreadyFiled: [] };
  if (verdict.alreadyFiled.length === 0) return { send: files, alreadyFiled: [] };
  // Nothing left to fetch: the caller decides between "nothing to do" and queueing nothing.
  return { send: files.filter((file) => verdict.wanted.has(file.remote_filename)), alreadyFiled: verdict.alreadyFiled };
};

const noteSkippedTracks = (deps: DownloadDeps, releaseId: number, skipped: readonly string[]): void => {
  if (skipped.length === 0) return;
  const noun = skipped.length === 1 ? "track" : "tracks";
  logActivity(deps.db, {
    level: "info",
    scope: "download",
    releaseId,
    message: `Not downloaded again: ${skipped.length} ${noun} already in the library.`,
  });
};

// Queues a chosen candidate's files: the whole folder, or the chosen files.
export const queueCandidate = async (
  deps: DownloadDeps,
  releaseId: number,
  input: QueueInput,
): Promise<QueueResult> => {
  const { db } = deps;
  const release = requireReleaseStatus(deps, releaseId);
  if (!QUEUEABLE_STATUSES.includes(release.status)) {
    throw new DownloadError(
      `This release is ${release.status}. Only releases with candidates or a finished download can be queued.`,
      409,
    );
  }

  const searchId = latestCompletedSearchId(db, releaseId);
  const candidate = db
    .prepare("SELECT id, peer_username FROM candidates WHERE id = ? AND release_id = ? AND search_id = ?")
    .get(input.candidateId, releaseId, searchId ?? -1) as { id: number; peer_username: string } | undefined;
  if (candidate === undefined) {
    throw new DownloadError("That source is from an older hunt. Hunt again to refresh the list.", 400);
  }

  const allFiles = db
    .prepare("SELECT id, remote_filename, size FROM candidate_files WHERE candidate_id = ? ORDER BY id")
    .all(candidate.id) as { id: number; remote_filename: string; size: number }[];

  let chosen = allFiles;
  if (input.fileIds !== undefined) {
    const wanted = new Set(input.fileIds);
    chosen = allFiles.filter((file) => wanted.has(file.id));
    if (wanted.size === 0 || chosen.length !== wanted.size) {
      throw new DownloadError("Those tracks are not part of this source.", 400);
    }
  }
  if (chosen.length === 0) {
    throw new DownloadError("This source has no tracks to download.", 400);
  }

  // A track the library already holds is not downloaded a second time — unless the user is deliberately adding a
  // *second source* to a release already in the library. That is what the status says: a release that was
  // "downloaded" before this click is a request for another copy (a different pressing, a better rip), and asking
  // for it and then refusing to file it would be broken. A retry, a failover or a re-queue arrives here while the
  // release is still `failed`/`candidates_found`, and those must never duplicate.
  const addingSecondSource = release.status === RELEASE_STATUS.downloaded;
  if (addingSecondSource) {
    // Read at settle time, when the status has already moved on. Cleared below once this batch is filed.
    db.prepare("UPDATE releases SET adding_second_source = 1 WHERE release_id = ?").run(releaseId);
  }
  if (input.fileIds === undefined && !addingSecondSource) {
    const { send, alreadyFiled } = skipFiledTracks(deps, releaseId, chosen);
    noteSkippedTracks(deps, releaseId, alreadyFiled);
    if (send.length === 0) {
      throw new DownloadError(
        alreadyFiled.length === 1
          ? "That track is already in your library, so nothing was downloaded."
          : `All ${alreadyFiled.length} tracks in this source are already in your library, so nothing was downloaded.`,
        409,
      );
    }
    if (alreadyFiled.length > 0) {
      return startDownload(deps, releaseId, candidate, send, "all");
    }
  }

  return startDownload(deps, releaseId, candidate, chosen, "all");
};

// Makes the given files of one candidate downloads of this release, and sends them to slskd as one batch.
// "all" replaces every download row of the release, for a new choice of source. A list of download ids replaces
// only those rows, so files already completed from another source stay.
export const startDownload = async (
  deps: DownloadDeps,
  releaseId: number,
  candidate: { id: number; peer_username: string },
  files: { id: number; remote_filename: string; size: number }[],
  supersedes: "all" | number[],
): Promise<QueueResult> => {
  const { db } = deps;
  const batchId = randomUUID();
  const stagingDir = stagingDirFor(releaseId, batchId);
  const now = new Date().toISOString();

  const rows = withTransaction(db, () => {
    if (supersedes === "all") {
      // Files from an earlier finished download are not tracked yet if it predates library_files. Record them
      // now, before their download rows go, so the library still counts them.
      db.prepare(
        "INSERT OR IGNORE INTO library_files (path, release_id) SELECT local_path, release_id FROM downloads WHERE release_id = ? AND local_path IS NOT NULL",
      ).run(releaseId);
      // Only the download rows are cleared. The files of an earlier download stay in library_files.
      db.prepare("DELETE FROM downloads WHERE release_id = ?").run(releaseId);
    } else if (supersedes.length > 0) {
      const marks = supersedes.map(() => "?").join(", ");
      db.prepare(`DELETE FROM downloads WHERE id IN (${marks})`).run(...supersedes);
    }
    db.prepare("UPDATE candidates SET is_chosen = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE release_id = ?").run(
      candidate.id,
      releaseId,
    );

    const insert = db.prepare(
      "INSERT INTO downloads (release_id, candidate_file_id, state, staging_dir, updated_at) VALUES (?, ?, 'queued', ?, ?)",
    );
    const inserted: FileToSubmit[] = [];
    for (const file of files) {
      const result = insert.run(releaseId, file.id, stagingDir, now);
      inserted.push({ id: Number(result.lastInsertRowid), remoteFilename: file.remote_filename, size: file.size });
    }

    db.prepare("UPDATE releases SET status = ?, status_message = NULL, updated_at = ? WHERE release_id = ?").run(
      RELEASE_STATUS.queued,
      now,
      releaseId,
    );
    return inserted;
  });

  emitChange({ kind: "release", releaseId });
  await submitFiles(deps, releaseId, candidate.peer_username, rows, batchId, stagingDir);
  return summarize(deps, releaseId);
};

// Sends one file of a track to a second source, racing the primary download. The release's chosen candidate does not
// change: is_chosen stays on the source the user picked.
export const startHedge = async (
  deps: DownloadDeps,
  releaseId: number,
  primaryId: number,
  peerUsername: string,
  file: { id: number; remote_filename: string; size: number },
): Promise<void> => {
  const batchId = randomUUID();
  const stagingDir = stagingDirFor(releaseId, batchId);
  const now = new Date().toISOString();
  const inserted = deps.db
    .prepare(
      "INSERT INTO downloads (release_id, candidate_file_id, state, staging_dir, hedge_of, updated_at) VALUES (?, ?, 'queued', ?, ?, ?)",
    )
    .run(releaseId, file.id, stagingDir, primaryId, now);
  emitChange({ kind: "release", releaseId });
  const row: FileToSubmit = { id: Number(inserted.lastInsertRowid), remoteFilename: file.remote_filename, size: file.size };
  await submitFiles(deps, releaseId, peerUsername, [row], batchId, stagingDir);
};

// The batch id is the last part of a staging dir, which is release-<id>/<batchId>.
const batchIdOf = (stagingDir: string | null): string | null => stagingDir?.split("/").pop() ?? null;

const failedRowsOf = (deps: DownloadDeps, releaseId: number): FailedRow[] =>
  deps.db
    .prepare(
      `SELECT d.id, cf.remote_filename, cf.size, c.peer_username, d.staging_dir
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE d.release_id = ? AND d.state = 'failed'
       ORDER BY d.id`,
    )
    .all(releaseId) as FailedRow[];

// Retry, first step. A failed file whose batch slskd still holds was accepted after our request timed out, so it is
// adopted, not sent again. Only a file slskd still holds, or finished, is adopted. A transfer slskd reports as failed stays failed.
export const adoptFailedDownloads = async (deps: DownloadDeps, releaseId: number): Promise<void> => {
  const release = requireReleaseStatus(deps, releaseId);
  if (release.status !== RELEASE_STATUS.failed) {
    throw new DownloadError("Only a release that stopped can be started again.", 409);
  }

  const failed = failedRowsOf(deps, releaseId);
  const byBatch = new Map<string, FailedRow[]>();
  for (const row of failed) {
    const batchId = batchIdOf(row.staging_dir);
    if (batchId === null) continue;
    const rows = byBatch.get(batchId) ?? [];
    rows.push(row);
    byBatch.set(batchId, rows);
  }

  let adopted = 0;
  for (const [batchId, rows] of byBatch) {
    const peer = rows[0]?.peer_username;
    const accepted = await findAcceptedBatch(deps, batchId);
    if (accepted === null || peer === undefined) continue;
    const usable = new Set(
      accepted.transfers
        .filter((transfer) => mapTransferState(transfer).state !== DOWNLOAD_STATE.failed)
        .map((transfer) => transfer.filename),
    );
    const adoptable = rows.filter((row) => usable.has(row.remote_filename));
    if (adoptable.length > 0) {
      recordBatchResponse(deps, releaseId, peer, adoptable.map(toFileToSubmit), batchId, { batch: accepted, failures: null });
      adopted += adoptable.length;
    }
  }
  if (adopted > 0 && adopted === failed.length) await settleRelease(deps, releaseId);
};

// Retry, last step. Sends the files still failed back to the source they failed on. Used only when no other
// source took them, so a retry never gives up on the only source there is.
// Returns how many files were held back because their peer is skipped as offline.
export const resendFailedDownloads = async (deps: DownloadDeps, releaseId: number): Promise<number> => {
  const failed = failedRowsOf(deps, releaseId);
  if (failed.length === 0) {
    // Nothing to re-queue. Settling finalizes the release if every file already completed.
    await settleRelease(deps, releaseId);
    return 0;
  }
  let heldForSkippedPeers = 0;

  // One candidate per release, so the failed files share one peer. Group anyway in case that changes.
  const byPeer = new Map<string, FailedRow[]>();
  for (const row of failed) {
    const rows = byPeer.get(row.peer_username) ?? [];
    rows.push(row);
    byPeer.set(row.peer_username, rows);
  }

  for (const [username, rows] of byPeer) {
    // A peer skipped as offline is not sent to. Its files stay failed until the skip ends.
    const skipped = await skippedPeersAmong(deps.clock, [username]);
    const remaining = skipped.get(username);
    if (remaining !== undefined) {
      heldForSkippedPeers += rows.length;
      // Auto-retry runs every few seconds, and an offline skip lasts up to a day: this line described the same
      // unchanged condition on every attempt. Each write emits an activity event, so the browser re-read the whole
      // list on each one (a change is never a 304) and the log filled with a minute counter that only ever went
      // down. One line per release and peer per window, like the disk-full and volume-outage notes above.
      const nowMs = Date.now();
      const key = `${releaseId}|${username}`;
      const previous = skippedPeerLoggedAt.get(key);
      if (previous === undefined || nowMs - previous >= SKIPPED_PEER_LOG_WINDOW_MS) {
        skippedPeerLoggedAt.set(key, nowMs);
        if (skippedPeerLoggedAt.size > 500) {
          for (const [existing, at] of skippedPeerLoggedAt) {
            if (nowMs - at >= SKIPPED_PEER_LOG_WINDOW_MS) skippedPeerLoggedAt.delete(existing);
          }
        }
        logActivity(deps.db, {
          level: "warn",
          scope: "download",
          releaseId,
          message: `Not retried: ${username} is skipped as offline. It returns in ${formatMinutes(remaining)}.`,
        });
      }
      continue;
    }
    const batchId = randomUUID();
    const stagingDir = stagingDirFor(releaseId, batchId);
    const now = new Date().toISOString();
    const submitted = withTransaction(deps.db, () => {
      deps.db.prepare("UPDATE releases SET status = ?, status_message = NULL, updated_at = ? WHERE release_id = ?").run(
        RELEASE_STATUS.queued,
        now,
        releaseId,
      );
      for (const row of rows) {
        deps.db
          .prepare(
            "UPDATE downloads SET state = 'queued', transfer_id = NULL, staging_dir = ?, error_message = NULL, updated_at = ? WHERE id = ?",
          )
          .run(stagingDir, now, row.id);
      }
      return rows.map(toFileToSubmit);
    });
    // The new batch already keeps old samples out (see telemetryFor). Forgetting them keeps Redis tidy.
    await deps.telemetry.forget(rows.map((row) => row.id));
    emitChange({ kind: "release", releaseId });
    await submitFiles(deps, releaseId, username, submitted, batchId, stagingDir);
  }
  return heldForSkippedPeers;
};

export const summarize = (deps: DownloadDeps, releaseId: number): QueueResult => {
  const rows = deps.db
    .prepare("SELECT state, COUNT(*) AS n FROM downloads WHERE release_id = ? GROUP BY state")
    .all(releaseId) as { state: string; n: number }[];
  const count = (state: string): number => rows.find((row) => row.state === state)?.n ?? 0;
  return { queued: count("queued") + count("downloading") + count("completed"), failed: count("failed") };
};
