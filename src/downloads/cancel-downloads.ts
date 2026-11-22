import { RELEASE_STATUS } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { SlskdError } from "../slskd/client.ts";
import type { DownloadDeps } from "./deps.ts";
import { DownloadError, requireReleaseStatus } from "./queue-downloads.ts";
import { settleRelease } from "./settle-release.ts";

// Files that are still waiting or transferring. A downloaded release has its files in the library already.
const CANCELABLE_STATUSES: readonly string[] = [RELEASE_STATUS.queued, RELEASE_STATUS.downloading];

type CancelRow = { id: number; transfer_id: string | null; username: string };

export type CancelResult = { cancelled: number };

const countRows = (deps: DownloadDeps, sql: string, releaseId: number): number =>
  (deps.db.prepare(sql).get(releaseId) as { n: number }).n;

// Cancels the files still waiting or transferring, in slskd first. Only then are their rows removed, so
// nothing keeps writing into the staging folder. Files that already finished stay and settle the release.
// If slskd fails partway, the files cancelled so far are still removed and the error says what is left.
export const cancelDownloads = async (deps: DownloadDeps, releaseId: number): Promise<CancelResult> => {
  const { db, client } = deps;
  const release = requireReleaseStatus(deps, releaseId);
  if (!CANCELABLE_STATUSES.includes(release.status)) {
    throw new DownloadError(
      `This release is ${release.status}. Only queued or downloading releases can be cancelled.`,
      409,
    );
  }

  const rows = db
    .prepare(
      `SELECT d.id, d.transfer_id, c.peer_username AS username
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE d.release_id = ? AND d.state IN ('queued', 'downloading')
       ORDER BY d.id`,
    )
    .all(releaseId) as CancelRow[];

  // A file slskd never accepted has no transfer to cancel. A transfer slskd no longer knows (404) is already gone.
  const cancelledIds: number[] = [];
  let failure: string | null = null;
  for (const row of rows) {
    try {
      if (row.transfer_id !== null) await client.cancelTransfer(row.username, row.transfer_id);
    } catch (error) {
      if (!(error instanceof SlskdError && error.status === 404)) {
        failure = error instanceof Error ? error.message : "Unknown error";
        break;
      }
    }
    cancelledIds.push(row.id);
  }

  if (cancelledIds.length > 0) {
    const marks = cancelledIds.map(() => "?").join(", ");
    db.prepare(`DELETE FROM downloads WHERE id IN (${marks})`).run(...cancelledIds);
  }

  const remaining = countRows(deps, "SELECT COUNT(*) AS n FROM downloads WHERE release_id = ?", releaseId);
  if (remaining > 0) {
    await settleRelease(deps, releaseId);
  } else {
    // Nothing left to download. Back to the candidates, or to downloaded when the library still has an earlier album.
    const inLibrary = countRows(deps, "SELECT COUNT(*) AS n FROM library_files WHERE release_id = ?", releaseId);
    const now = new Date().toISOString();
    if (inLibrary > 0) {
      db.prepare(
        `UPDATE releases SET status = ?, status_message = NULL, updated_at = ?, in_library_at = ? WHERE release_id = ?`,
      ).run(RELEASE_STATUS.downloaded, now, now, releaseId);
    } else {
      db.prepare("UPDATE releases SET status = ?, status_message = NULL, updated_at = ? WHERE release_id = ?").run(
        RELEASE_STATUS.candidates_found,
        now,
        releaseId,
      );
    }
  }
  emitChange({ kind: "release", releaseId });

  logActivity(db, {
    level: failure === null ? "info" : "warn",
    scope: "download",
    releaseId,
    message:
      failure === null
        ? `Cancelled ${cancelledIds.length} files`
        : `Cancelled ${cancelledIds.length} of ${rows.length} files. slskd failed on the next one: ${failure}`,
  });

  if (failure !== null) {
    throw new DownloadError(
      `slskd did not cancel every file (${failure}). ${cancelledIds.length} were removed. Cancel again for the rest.`,
      502,
    );
  }
  return { cancelled: cancelledIds.length };
};
