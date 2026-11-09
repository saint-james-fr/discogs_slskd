import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS } from "../db/schema.ts";
import { FAILURE_REASON } from "../releases/failure-reason.ts";

export type RecoverStuckSearchesResult = {
  interruptedSearches: number;
  resetSearching: number;
  markedFailed: number;
  affectedReleaseIds: number[];
};

// Releases left in `searching` with no live slskd search, and search rows still marked running.
export const recoverStuckSearches = (
  db: DatabaseSync,
  orphanMessage: string,
): RecoverStuckSearchesResult => {
  const now = nowIso();
  const searchingIds = (
    db
      .prepare("SELECT release_id FROM releases WHERE status = ?")
      .all(RELEASE_STATUS.searching) as { release_id: number }[]
  ).map((row) => row.release_id);
  const orphanIds = (
    db
      .prepare(
        `SELECT release_id FROM releases WHERE status = ?
         AND release_id NOT IN (
           SELECT br.release_id FROM batch_releases br JOIN batches b ON b.id = br.batch_id
           WHERE b.state IN ('queued', 'running'))`,
      )
      .all(RELEASE_STATUS.search_queued) as { release_id: number }[]
  ).map((row) => row.release_id);

  const interrupted = db
    .prepare("UPDATE searches SET state = 'interrupted', finished_at = ? WHERE state = 'running'")
    .run(now);
  const reset = db
    .prepare("UPDATE releases SET status = ?, updated_at = ? WHERE status = ?")
    .run(RELEASE_STATUS.search_queued, now, RELEASE_STATUS.searching);
  const marked = db
    .prepare(
      `UPDATE releases SET status = 'failed', status_message = ?, failure_reason = ?, updated_at = ?
       WHERE status = ? AND release_id NOT IN (
         SELECT br.release_id FROM batch_releases br JOIN batches b ON b.id = br.batch_id
         WHERE b.state IN ('queued', 'running'))`,
    )
    .run(orphanMessage, FAILURE_REASON.search_stopped, now, RELEASE_STATUS.search_queued);

  const affected = new Set<number>([...searchingIds, ...orphanIds]);
  return {
    interruptedSearches: Number(interrupted.changes),
    resetSearching: Number(reset.changes),
    markedFailed: Number(marked.changes),
    affectedReleaseIds: [...affected],
  };
};

const nowIso = (): string => new Date().toISOString();

export const countSearchingReleases = (db: DatabaseSync): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM releases WHERE status = ?").get(RELEASE_STATUS.searching) as { n: number })
    .n;
