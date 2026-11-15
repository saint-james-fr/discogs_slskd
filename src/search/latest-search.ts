import type { DatabaseSync } from "node:sqlite";

// Gap-fill merges recent hunts (album + per-track) so an older track search still offers options after a newer album hunt.
export const GAP_HUNT_SEARCH_MERGE_LIMIT = 12;

// Candidates shown to the user come from the newest search that completed.
// Older searches stay in the database as history.
export const latestCompletedSearchId = (db: DatabaseSync, releaseId: number): number | null => {
  const row = db
    .prepare("SELECT id FROM searches WHERE release_id = ? AND state = 'completed' ORDER BY id DESC LIMIT 1")
    .get(releaseId) as { id: number } | undefined;
  return row?.id ?? null;
};

export const recentCompletedSearchIds = (
  db: DatabaseSync,
  releaseId: number,
  limit: number = GAP_HUNT_SEARCH_MERGE_LIMIT,
): number[] => {
  const rows = db
    .prepare(
      "SELECT id FROM searches WHERE release_id = ? AND state = 'completed' ORDER BY id DESC LIMIT ?",
    )
    .all(releaseId, limit) as { id: number }[];
  return rows.map((row) => row.id);
};
