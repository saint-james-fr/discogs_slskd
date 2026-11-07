import type { DatabaseSync } from "node:sqlite";

import { selectionWhere, type SelectionFilter } from "./list-releases.ts";

export type Selection = {
  ids: number[];
  // Matches the filter, even when it is longer than ids.
  total: number;
};

// Resolves a filter to release ids, for "search everything matching". Ordered by artist so a truncated run
// is deterministic rather than arbitrary. Callers cap the size; this function does not truncate silently.
export const selectReleaseIds = (db: DatabaseSync, filter: SelectionFilter): Selection => {
  const { where, params } = selectionWhere(filter);
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
  const rows = db
    .prepare(
      `SELECT release_id FROM releases ${where}
       ORDER BY artist_normalized COLLATE NOCASE, title COLLATE NOCASE, release_id`,
    )
    .all(...params) as { release_id: number }[];
  return { ids: rows.map((row) => row.release_id), total };
};
