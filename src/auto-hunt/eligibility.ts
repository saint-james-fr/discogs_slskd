import type { DatabaseSync } from "node:sqlite";

import { SEARCHABLE_STATUSES } from "../batches/batch-runner.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { selectionWhere, type SelectionFilter } from "../releases/list-releases.ts";

const AUTO_HUNT_DEFAULT_SEARCH: readonly ReleaseStatus[] = [
  RELEASE_STATUS.not_searched,
  RELEASE_STATUS.no_good_match,
  RELEASE_STATUS.failed,
];

export const huntStatusesForAuto = (filter: SelectionFilter): ReleaseStatus[] => {
  if (filter.status !== undefined) {
    if (filter.status === RELEASE_STATUS.candidates_found) return [];
    return SEARCHABLE_STATUSES.includes(filter.status) ? [filter.status] : [];
  }
  if (filter.statuses !== undefined) {
    return filter.statuses.filter(
      (status) => status !== RELEASE_STATUS.candidates_found && SEARCHABLE_STATUSES.includes(status),
    );
  }
  return [...AUTO_HUNT_DEFAULT_SEARCH];
};

export const downloadStatusesForAuto = (filter: SelectionFilter): ReleaseStatus[] => {
  if (filter.status !== undefined) {
    return filter.status === RELEASE_STATUS.candidates_found ? [filter.status] : [];
  }
  if (filter.statuses !== undefined) {
    return filter.statuses.filter((status) => status === RELEASE_STATUS.candidates_found);
  }
  return [RELEASE_STATUS.candidates_found];
};

const filterWithStatuses = (filter: SelectionFilter, statuses: ReleaseStatus[]): SelectionFilter | null => {
  if (statuses.length === 0) return null;
  if (filter.status !== undefined) return filter;
  const { status: _drop, statuses: _dropStatuses, ...rest } = filter;
  return { ...rest, statuses: [...statuses] };
};

export const releaseMatchesFilter = (db: DatabaseSync, releaseId: number, filter: SelectionFilter): boolean => {
  const { where, params } = selectionWhere(filter);
  const row = db.prepare(`SELECT 1 AS ok FROM releases ${where} AND release_id = ?`).get(...params, releaseId) as
    | { ok: number }
    | undefined;
  return row !== undefined;
};

export const selectIdsForHuntStatuses = (
  db: DatabaseSync,
  filter: SelectionFilter,
  limit: number,
): { ids: number[]; total: number } => {
  const effective = filterWithStatuses(filter, huntStatusesForAuto(filter));
  if (effective === null) return { ids: [], total: 0 };
  const { where, params } = selectionWhere(effective);
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
  const rows = db
    .prepare(
      `SELECT release_id FROM releases ${where}
       ORDER BY artist_normalized COLLATE NOCASE, title COLLATE NOCASE, release_id
       LIMIT ?`,
    )
    .all(...params, limit) as { release_id: number }[];
  return { ids: rows.map((row) => row.release_id), total };
};

export const selectIdsForDownloadStatuses = (
  db: DatabaseSync,
  filter: SelectionFilter,
  limit: number,
): number[] => {
  const effective = filterWithStatuses(filter, downloadStatusesForAuto(filter));
  if (effective === null) return [];
  const { where, params } = selectionWhere(effective);
  const rows = db
    .prepare(
      `SELECT release_id FROM releases ${where}
       ORDER BY artist_normalized COLLATE NOCASE, title COLLATE NOCASE, release_id
       LIMIT ?`,
    )
    .all(...params, limit) as { release_id: number }[];
  return rows.map((row) => row.release_id);
};

export const autoHuntCounts = (
  db: DatabaseSync,
  filter: SelectionFilter,
): { needSearch: number; searching: number; needDownload: number } => {
  const needSearch = selectIdsForHuntStatuses(db, filter, Number.MAX_SAFE_INTEGER).total;
  const searchFilter = filterWithStatuses(filter, [
    RELEASE_STATUS.search_queued,
    RELEASE_STATUS.searching,
  ]);
  let searching = 0;
  if (searchFilter !== null) {
    const { where, params } = selectionWhere(searchFilter);
    searching = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
  }
  const downloadFilter = filterWithStatuses(filter, downloadStatusesForAuto(filter));
  let needDownload = 0;
  if (downloadFilter !== null) {
    const { where, params } = selectionWhere(downloadFilter);
    needDownload = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
  }
  return { needSearch, searching, needDownload };
};
