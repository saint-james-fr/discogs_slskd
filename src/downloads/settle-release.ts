import { DOWNLOAD_STATE, RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { finalizeRelease } from "../library/finalize-release.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { loadAutoRetrySettings } from "../settings/auto-retry-settings.ts";
import { resetAutoRetryAttempts } from "./auto-retry.ts";
import type { DownloadDeps } from "./deps.ts";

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

const setStatus = (deps: DownloadDeps, releaseId: number, status: ReleaseStatus, message: string | null): void => {
  deps.db
    .prepare("UPDATE releases SET status = ?, status_message = ?, updated_at = ? WHERE release_id = ?")
    .run(status, message, new Date().toISOString(), releaseId);
  emitChange({ kind: "release", releaseId });
};

// A release being settled right now. Finalizing a release awaits the filesystem, so a poll tick and a request
// handler can both reach settleRelease for the same release mid-move; the second would find the source gone and
// report a failed library move for a release that is fine. One settle per release at a time is enough: the status
// is derived from the rows, so the one already running writes the same answer.
const settling = new Set<number>();

// Sets a release's status from its file rows. A release is downloaded only when every file is
// completed and moved into the library. Any failed file leaves it failed until it is retried.
export const settleRelease = async (deps: DownloadDeps, releaseId: number): Promise<void> => {
  if (settling.has(releaseId)) return;
  settling.add(releaseId);
  try {
    await settle(deps, releaseId);
  } finally {
    settling.delete(releaseId);
  }
};

const settle = async (deps: DownloadDeps, releaseId: number): Promise<void> => {
  const counts = countStates(deps, releaseId);
  if (counts.total === 0) return;

  if (counts.queued + counts.downloading > 0) {
    const started = counts.downloading > 0 || counts.completed > 0;
    setStatus(deps, releaseId, started ? RELEASE_STATUS.downloading : RELEASE_STATUS.queued, null);
    return;
  }

  if (counts.failed > 0) {
    const firstError = deps.db
      .prepare("SELECT error_message FROM downloads WHERE release_id = ? AND state = 'failed' AND error_message IS NOT NULL ORDER BY id LIMIT 1")
      .get(releaseId) as { error_message: string } | undefined;
    // Row errors carry their own "Retry." hint (they are shown alone in the release panel). Here the sentence
    // continues with what happens next, so that trailing hint and the final period are dropped first.
    const reason = firstError ? `: ${firstError.error_message.replace(/(?:\.\s*)?Retry\.?$/, "")}` : "";
    const next = loadAutoRetrySettings(deps.db).enabled ? "Auto-retry re-queues them." : "Retry to re-queue them.";
    const message = `${counts.failed} of ${counts.total} files failed${reason}. ${next}`;
    setStatus(deps, releaseId, RELEASE_STATUS.failed, message);
    logActivity(deps.db, { level: "error", scope: "download", releaseId, message });
    return;
  }

  try {
    const result = await finalizeRelease(deps, releaseId);
    // The files are in the library, so the attempts spent on getting them here are done with. Before setStatus,
    // so its single change event covers both writes.
    resetAutoRetryAttempts(deps.db, releaseId);
    setStatus(deps, releaseId, RELEASE_STATUS.downloaded, null);
    logActivity(deps.db, {
      level: "info",
      scope: "library",
      releaseId,
      message: `All ${counts.total} files done, moved to ${result.libraryPath}`,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    setStatus(deps, releaseId, RELEASE_STATUS.failed, `Could not move files to the library: ${message}`);
    logActivity(deps.db, { level: "error", scope: "library", releaseId, message: `Could not move files to the library: ${message}` });
  }
};
