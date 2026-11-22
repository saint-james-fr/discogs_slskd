import { DOWNLOAD_STATE, RELEASE_STATUS } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { FAILURE_REASON } from "../releases/failure-reason.ts";
import type { DownloadDeps } from "./deps.ts";
import { PHANTOM_DISK_FAILURE } from "./missing-file-debounce.ts";
import { reconcileCompletedCopies, rowSourceReady } from "./reconcile-completed.ts";
import { settleRelease } from "./settle-release.ts";

export { PHANTOM_DISK_FAILURE };

type FalseFailureRow = {
  id: number;
  release_id: number;
  staging_dir: string | null;
  local_path: string | null;
  remote_filename: string;
  size: number;
};

// Rows that failed only because reconcile ran while a volume was away. Restore completed when the files are back.
export const restoreFalseDiskFailures = (deps: DownloadDeps): number[] => {
  const { db } = deps;
  const rows = db
    .prepare(
      `SELECT d.id, d.release_id, d.staging_dir, d.local_path, cf.remote_filename, cf.size
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.state = ? AND d.error_message LIKE ?`,
    )
    .all(DOWNLOAD_STATE.failed, `%${PHANTOM_DISK_FAILURE}%`) as FalseFailureRow[];
  if (rows.length === 0) return [];

  const now = new Date().toISOString();
  const restore = db.prepare(
    `UPDATE downloads SET state = ?, error_message = NULL, updated_at = ? WHERE id = ?`,
  );
  const touched = new Set<number>();
  for (const row of rows) {
    if (!rowSourceReady(deps, row.release_id, row)) continue;
    restore.run(DOWNLOAD_STATE.completed, now, row.id);
    touched.add(row.release_id);
  }
  for (const releaseId of touched) {
    emitChange({ kind: "release", releaseId });
  }
  return [...touched];
};

export const healVolumeOutage = async (deps: DownloadDeps): Promise<void> => {
  const fromRows = restoreFalseDiskFailures(deps);
  const releaseIds = new Set(fromRows);

  const stuck = deps.db
    .prepare(
      `SELECT release_id FROM releases
       WHERE status = ? AND (status_message LIKE ? OR failure_reason = ?)`,
    )
    .all(RELEASE_STATUS.failed, `%${PHANTOM_DISK_FAILURE}%`, FAILURE_REASON.library_move) as { release_id: number }[];
  for (const { release_id } of stuck) releaseIds.add(release_id);

  const inFlight = deps.db
    .prepare("SELECT release_id FROM releases WHERE status IN ('queued', 'downloading')")
    .all() as { release_id: number }[];
  for (const { release_id } of inFlight) releaseIds.add(release_id);

  for (const releaseId of releaseIds) {
    await reconcileCompletedCopies(deps, releaseId);
    await settleRelease(deps, releaseId);
  }
};
