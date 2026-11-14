import type { DatabaseSync } from "node:sqlite";

import { SEARCHABLE_STATUSES } from "../batches/batch-runner.ts";
import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { selectionWhere, type SelectionFilter } from "../releases/list-releases.ts";
import type { AutoHuntSettings } from "../settings/auto-hunt-settings.ts";

/**
 * What auto hunts on its own: releases it has never searched. A release that came back `no_good_match` or `failed`
 * is settled, and re-queueing it loops forever — the top-up runs after every search, picks the same release first,
 * and searches it again a second later. Those live in the Waiting view's lanes and are retried by hand.
 */
const AUTO_HUNT_DEFAULT_HUNT_STATUSES: readonly ReleaseStatus[] = [RELEASE_STATUS.not_searched];

/**
 * The scope Auto Hunt actually works in. "Include wantlist" is a scope change, not a filter change: it is applied
 * here, at the one point every selection and count passes through, so nothing else has to know the setting exists
 * and the persisted filter never carries it (R24, KTD6). Read fresh by the caller, so flipping it applies to the
 * next top-up without a restart.
 */
export const effectiveAutoHuntFilter = (settings: AutoHuntSettings): SelectionFilter =>
  settings.includeWantlist ? { ...settings.filter, wantlist: true } : settings.filter;

/** Collection scope (decades, genres, …) without the status tab — used when a hunt finishes and status moves on. */
const scopeWithoutStatus = (filter: SelectionFilter): SelectionFilter => {
  const { status: _s, statuses: _ss, ...rest } = filter;
  return rest;
};

/** The ids the download sweep may consider, resolved through the filter's own scope so a wanted record that auto
 * already hunted can be downloaded when include-wantlist is on. */
export const downloadCandidateIds = (db: DatabaseSync, filter: SelectionFilter, limit: number): number[] => {
  const { where, params } = selectionWhere({ ...filter, statuses: downloadStatusesForAuto(filter) });
  const rows = db
    .prepare(
      `SELECT release_id FROM releases ${where}
       ORDER BY artist_normalized COLLATE NOCASE, title COLLATE NOCASE, release_id
       LIMIT ?`,
    )
    .all(...params, limit) as { release_id: number }[];
  return rows.map((row) => row.release_id);
};

export const releaseMatchesScope = (db: DatabaseSync, releaseId: number, filter: SelectionFilter): boolean =>
  releaseMatchesFilter(db, releaseId, scopeWithoutStatus(filter));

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
  return [...AUTO_HUNT_DEFAULT_HUNT_STATUSES];
};

const downloadScopeFilter = (filter: SelectionFilter): SelectionFilter =>
  filter.status === RELEASE_STATUS.candidates_found || filter.statuses?.includes(RELEASE_STATUS.candidates_found)
    ? filter
    : { ...scopeWithoutStatus(filter), statuses: [RELEASE_STATUS.candidates_found] };

export const downloadStatusesForAuto = (filter: SelectionFilter): ReleaseStatus[] => [RELEASE_STATUS.candidates_found];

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
  const scoped = downloadScopeFilter(filter);
  const effective = filterWithStatuses(scoped, downloadStatusesForAuto(filter));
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
): { needSearch: number; searching: number; needDownload: number; transferring: number } => {
  const huntEffective = filterWithStatuses(filter, huntStatusesForAuto(filter));
  let needSearch = 0;
  if (huntEffective !== null) {
    const { where, params } = selectionWhere(huntEffective);
    needSearch = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
  }
  const searchFilter = filterWithStatuses(scopeWithoutStatus(filter), [
    RELEASE_STATUS.search_queued,
    RELEASE_STATUS.searching,
  ]);
  let searching = 0;
  if (searchFilter !== null) {
    const { where, params } = selectionWhere(searchFilter);
    searching = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
  }
  const downloadFilter = filterWithStatuses(downloadScopeFilter(filter), downloadStatusesForAuto(filter));
  let needDownload = 0;
  if (downloadFilter !== null) {
    const { where, params } = selectionWhere(downloadFilter);
    needDownload = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
  }
  const transferFilter = filterWithStatuses(scopeWithoutStatus(filter), [
    RELEASE_STATUS.queued,
    RELEASE_STATUS.downloading,
  ]);
  let transferring = 0;
  if (transferFilter !== null) {
    const { where, params } = selectionWhere(transferFilter);
    transferring = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${where}`).get(...params) as { n: number }).n;
  }
  return { needSearch, searching, needDownload, transferring };
};
