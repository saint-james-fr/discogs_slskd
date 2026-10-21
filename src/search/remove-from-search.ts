import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { withTransaction } from "../db/transaction.ts";
import { emitChange } from "../live/events.ts";

// Waiting for a search, being searched, or with candidates to pick from. Later statuses are past the search.
export const REMOVABLE_STATUSES: readonly ReleaseStatus[] = [
  RELEASE_STATUS.search_queued,
  RELEASE_STATUS.searching,
  RELEASE_STATUS.candidates_found,
];

export type RemoveFromSearchResult = {
  removed: number[];
  skipped: { releaseId: number; reason: string }[];
};

// Takes releases out of the search and back to the collection. Their searches are marked removed, so
// the candidates stop showing and a running search discards its results when it ends.
export const removeFromSearch = (db: DatabaseSync, releaseIds: number[]): RemoveFromSearchResult => {
  const removed: number[] = [];
  const skipped: RemoveFromSearchResult["skipped"] = [];
  const now = new Date().toISOString();
  const findRelease = db.prepare("SELECT status FROM releases WHERE release_id = ?");
  const cancelSearches = db.prepare(
    "UPDATE searches SET state = 'removed', finished_at = ? WHERE release_id = ? AND state IN ('running', 'completed')",
  );
  const resetRelease = db.prepare("UPDATE releases SET status = ?, status_message = NULL, updated_at = ? WHERE release_id = ?");

  withTransaction(db, () => {
    for (const releaseId of new Set(releaseIds)) {
      const row = findRelease.get(releaseId) as { status: ReleaseStatus } | undefined;
      if (row === undefined) {
        skipped.push({ releaseId, reason: "not in the collection" });
      } else if (!REMOVABLE_STATUSES.includes(row.status)) {
        skipped.push({ releaseId, reason: `status is ${row.status}` });
      } else {
        cancelSearches.run(now, releaseId);
        resetRelease.run(RELEASE_STATUS.not_searched, now, releaseId);
        removed.push(releaseId);
      }
    }
  });
  for (const releaseId of removed) emitChange({ kind: "release", releaseId });
  return { removed, skipped };
};
