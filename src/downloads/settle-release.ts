import { DOWNLOAD_STATE, RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { finalizeRelease } from "../library/finalize-release.ts";
import { logActivity } from "../monitor/activity-log.ts";
import {
  classifyDownloadFailure,
  FAILURE_REASON,
  type FailureReason,
} from "../releases/failure-reason.ts";
import { loadAutoRetrySettings } from "../settings/auto-retry-settings.ts";
import { resetAutoRetryAttempts } from "./auto-retry.ts";
import type { DownloadDeps } from "./deps.ts";
import { syncIncompleteAlbumLane } from "../releases/incomplete-album.ts";
import { clearMissingRelease, missingReleaseShouldFail, PHANTOM_DISK_FAILURE } from "./missing-file-debounce.ts";
import { reconcileCompletedCopies } from "./reconcile-completed.ts";

type StateCounts = {
  queued: number;
  downloading: number;
  completed: number;
  failed: number;
  total: number;
};

const countStates = (deps: DownloadDeps, releaseId: number): StateCounts => {
  const rows = deps.db
    .prepare("SELECT state, COUNT(*) AS n FROM downloads WHERE release_id = ? GROUP BY state")
    .all(releaseId) as { state: string; n: number }[];
  const counts: StateCounts = { queued: 0, downloading: 0, completed: 0, failed: 0, total: 0 };
  for (const row of rows) {
    // A superseded file was replaced by another source for its track, so it is neither done nor missing.
    if (row.state === DOWNLOAD_STATE.superseded) continue;
    if (row.state === "queued") counts.queued = row.n;
    if (row.state === "downloading") counts.downloading = row.n;
    if (row.state === "completed") counts.completed = row.n;
    if (row.state === "failed") counts.failed = row.n;
    counts.total += row.n;
  }
  return counts;
};

const setStatus = (
  deps: DownloadDeps,
  releaseId: number,
  status: ReleaseStatus,
  message: string | null,
  failureReason: FailureReason | null = null,
): void => {
  deps.db
    .prepare(
      "UPDATE releases SET status = ?, status_message = ?, failure_reason = ?, updated_at = ? WHERE release_id = ?",
    )
    .run(status, message, failureReason, new Date().toISOString(), releaseId);
  emitChange({ kind: "release", releaseId });
};

// Sets a release's status from its file rows. A release is downloaded only when every file is
// completed and moved into the library. Any failed file leaves it failed until it is retried.
export const settleRelease = (deps: DownloadDeps, releaseId: number): void => {
  const counts = countStates(deps, releaseId);
  if (counts.total === 0) return;

  if (counts.queued + counts.downloading > 0) {
    const started = counts.downloading > 0 || counts.completed > 0;
    setStatus(deps, releaseId, started ? RELEASE_STATUS.downloading : RELEASE_STATUS.queued, null, null);
    return;
  }

  if (counts.failed > 0) {
    const firstError = deps.db
      .prepare("SELECT error_message FROM downloads WHERE release_id = ? AND state = 'failed' AND error_message IS NOT NULL ORDER BY id LIMIT 1")
      .get(releaseId) as { error_message: string } | undefined;
    // Row errors carry their own "Retry." hint (they are shown alone in the release panel). Here the sentence
    // continues with what happens next, so that trailing hint and the final period are dropped first.
    // The summary already opens with "did not arrive", so the cause continues that sentence in lower case rather
    // than starting a second one that says the same thing again.
    const because = firstError?.error_message.replace(/(?:\.\s*)?Retry\.?$/, "") ?? "";
    const reason = because === "" ? "" : `: ${because.charAt(0).toLowerCase()}${because.slice(1)}`;
    const next = loadAutoRetrySettings(deps.db).enabled ? "Trying again on its own." : "Retry to start them again.";
    // "1 of 3 tracks": the noun agrees with the total, not with the number that failed.
    const track = counts.total === 1 ? "track" : "tracks";
    const message = `${counts.failed} of ${counts.total} ${track} did not arrive${reason}. ${next}`;
    setStatus(
      deps,
      releaseId,
      RELEASE_STATUS.failed,
      message,
      classifyDownloadFailure(firstError?.error_message ?? message),
    );
    logActivity(deps.db, { level: "error", scope: "download", releaseId, message });
    return;
  }

  try {
    reconcileCompletedCopies(deps, releaseId);
    const result = finalizeRelease(deps, releaseId);
    // The files are in the library, so the attempts spent on getting them here are done with. Before setStatus,
    // so its single change event covers both writes.
    resetAutoRetryAttempts(deps.db, releaseId);
    clearMissingRelease(releaseId);
    setStatus(deps, releaseId, RELEASE_STATUS.downloaded, null, null);
    syncIncompleteAlbumLane(deps.db, releaseId);
    logActivity(deps.db, {
      level: "info",
      scope: "library",
      releaseId,
      message: `All ${counts.total} files done, moved to ${result.libraryPath}`,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    // A file that is merely slow to appear on a network volume is not a failed move. Hold the release where it
    // is and let the next poll retry, instead of labelling it failed and starting an auto-retry loop.
    if (message.includes(PHANTOM_DISK_FAILURE) && !missingReleaseShouldFail(releaseId)) return;
    clearMissingRelease(releaseId);
    setStatus(
      deps,
      releaseId,
      RELEASE_STATUS.failed,
      `Could not move files to the library: ${message}`,
      FAILURE_REASON.library_move,
    );
    logActivity(deps.db, { level: "error", scope: "library", releaseId, message: `Could not move files to the library: ${message}` });
  }
};
