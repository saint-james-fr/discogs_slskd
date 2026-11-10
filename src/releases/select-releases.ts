import type { DatabaseSync } from "node:sqlite";

import { MAX_BATCH_CHUNK } from "../batches/start-chunked.ts";
import { selectionWhere, type SelectionFilter } from "./list-releases.ts";

/** Per-request cap for APIs that resolve a filter to ids without chunking (see auto hunt top-up). */
export const MAX_BATCH_REQUEST = MAX_BATCH_CHUNK;

export type Selection = {
  ids: number[];
  // Matches the filter, even when it is longer than ids.
  total: number;
};

// Resolves a filter to release ids, for "search everything matching". Ordered by artist so a truncated run
// is deterministic rather than arbitrary. Callers cap the size; this function does not truncate silently.
export const selectReleaseIds = (
  db: DatabaseSync,
  filter: SelectionFilter,
  limit?: number,
): Selection => {
  const { where, params } = selectionWhere(filter);
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
  if (total === 0) return { ids: [], total: 0 };
  const rows =
    limit === undefined
      ? (db
          .prepare(
            `SELECT release_id FROM releases ${where}
             ORDER BY artist_normalized COLLATE NOCASE, title COLLATE NOCASE, release_id`,
          )
          .all(...params) as { release_id: number }[])
      : (db
          .prepare(
            `SELECT release_id FROM releases ${where}
             ORDER BY artist_normalized COLLATE NOCASE, title COLLATE NOCASE, release_id
             LIMIT ?`,
          )
          .all(...params, limit) as { release_id: number }[]);
  return { ids: rows.map((row) => row.release_id), total };
};
