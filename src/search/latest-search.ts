import type { DatabaseSync } from "node:sqlite";

// Candidates shown to the user come from the newest search that completed.
// Older searches stay in the database as history.
export const latestCompletedSearchId = (db: DatabaseSync, releaseId: number): number | null => {
  const row = db
    .prepare("SELECT id FROM searches WHERE release_id = ? AND state = 'completed' ORDER BY id DESC LIMIT 1")
    .get(releaseId) as { id: number } | undefined;
  return row?.id ?? null;
};
