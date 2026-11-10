import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { IS_DOWNLOAD_ERROR_SQL } from "../releases/failure-kind.ts";
import type { FailureReason } from "../releases/failure-reason.ts";

const GENRE_ROW_LIMIT = 25;
export const NO_GENRE_LABEL = "(No genre)";

export type StatisticsEnrichment = {
  total: number;
  withGenres: number;
  withCover: number;
  syncedFromDiscogs: number;
};

export type StatisticsRates = {
  downloadedPct: number;
  failedPct: number;
  noMatchPct: number;
  huntedPct: number;
  /** Failed as a share of releases that have been hunted at least once. */
  failedOfHuntedPct: number;
  noMatchOfHuntedPct: number;
  downloadedCount: number;
  failedCount: number;
  noGoodMatchCount: number;
  huntedCount: number;
};

export type StatisticsFailures = {
  downloadErrors: number;
  searchErrors: number;
  byReason: { reason: FailureReason | null; count: number }[];
};

export type StatisticsGenreRow = {
  genre: string;
  inCollection: number;
  downloaded: number;
  failed: number;
  noGoodMatch: number;
  inProgress: number;
  notSearched: number;
  gotPct: number;
};

export type StatisticsQualityRow = {
  tier: string;
  count: number;
};

// Answers "hunted 1,695 and in library 998 — where are the other 697?" without the reader doing subtraction.
// Every collection release lands in exactly one bucket, so the parts always sum to `total`.
export type StatisticsAccounting = {
  inLibrary: number;
  notHunted: number;
  searchedNoMatch: number;
  // Failed or waiting on a choice: the releases the Needs-you lanes draw from.
  waitingOnYou: number;
  // Queued, searching or transferring right now.
  working: number;
  total: number;
};

export type StatisticsSnapshot = {
  generatedAt: string;
  enrichment: StatisticsEnrichment;
  funnel: Record<ReleaseStatus, number>;
  rates: StatisticsRates;
  accounting: StatisticsAccounting;
  failures: StatisticsFailures;
  genres: StatisticsGenreRow[];
  ungenredTotal: number;
  qualityTiers: StatisticsQualityRow[];
};

const pct = (part: number, whole: number): number =>
  whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10;

const emptyFunnel = (): Record<ReleaseStatus, number> => ({
  [RELEASE_STATUS.not_searched]: 0,
  [RELEASE_STATUS.search_queued]: 0,
  [RELEASE_STATUS.searching]: 0,
  [RELEASE_STATUS.candidates_found]: 0,
  [RELEASE_STATUS.queued]: 0,
  [RELEASE_STATUS.downloading]: 0,
  [RELEASE_STATUS.downloaded]: 0,
  [RELEASE_STATUS.no_good_match]: 0,
  [RELEASE_STATUS.failed]: 0,
});

const genreRowOf = (
  genre: string,
  byStatus: Map<string, number>,
  inCollection: number,
): StatisticsGenreRow => {
  const downloaded = byStatus.get(RELEASE_STATUS.downloaded) ?? 0;
  const failed = byStatus.get(RELEASE_STATUS.failed) ?? 0;
  const noGoodMatch = byStatus.get(RELEASE_STATUS.no_good_match) ?? 0;
  const notSearched = byStatus.get(RELEASE_STATUS.not_searched) ?? 0;
  const inProgress =
    inCollection - downloaded - failed - noGoodMatch - notSearched;
  return {
    genre,
    inCollection,
    downloaded,
    failed,
    noGoodMatch,
    inProgress,
    notSearched,
    gotPct: pct(downloaded, inCollection),
  };
};

export const buildStatisticsSnapshot = (db: DatabaseSync): StatisticsSnapshot => {
  const enrichmentRow = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN genres IS NOT NULL AND trim(genres) <> '' AND genres <> '[]' THEN 1 ELSE 0 END) AS with_genres,
         SUM(CASE WHEN cover_url IS NOT NULL OR thumb_url IS NOT NULL THEN 1 ELSE 0 END) AS with_cover,
         SUM(CASE WHEN discogs_synced_at IS NOT NULL THEN 1 ELSE 0 END) AS synced
       FROM releases
       WHERE in_collection = 1`,
    )
    .get() as {
    total: number;
    with_genres: number;
    with_cover: number;
    synced: number;
  };

  const funnel = emptyFunnel();
  const funnelRows = db
    .prepare(
      `SELECT status, COUNT(*) AS n FROM releases WHERE in_collection = 1 GROUP BY status`,
    )
    .all() as { status: ReleaseStatus; n: number }[];
  for (const row of funnelRows) {
    if (row.status in funnel) funnel[row.status] = row.n;
  }

  const total = enrichmentRow.total;
  const hunted = total - funnel[RELEASE_STATUS.not_searched];
  const downloadedCount = funnel[RELEASE_STATUS.downloaded];
  const failedCount = funnel[RELEASE_STATUS.failed];
  const noGoodMatchCount = funnel[RELEASE_STATUS.no_good_match];
  const rates: StatisticsRates = {
    downloadedPct: pct(downloadedCount, total),
    failedPct: pct(failedCount, total),
    noMatchPct: pct(noGoodMatchCount, total),
    huntedPct: pct(hunted, total),
    failedOfHuntedPct: pct(failedCount, hunted),
    noMatchOfHuntedPct: pct(noGoodMatchCount, hunted),
    downloadedCount,
    failedCount,
    noGoodMatchCount,
    huntedCount: hunted,
  };

  // Six disjoint buckets over status. Every collection release is in exactly one, so they sum to `total`;
  // tests assert that identity rather than literal counts, per repo convention.
  const accounting: StatisticsAccounting = {
    inLibrary: downloadedCount,
    notHunted: funnel[RELEASE_STATUS.not_searched],
    searchedNoMatch: noGoodMatchCount,
    waitingOnYou: failedCount + funnel[RELEASE_STATUS.candidates_found],
    working:
      funnel[RELEASE_STATUS.search_queued] +
      funnel[RELEASE_STATUS.searching] +
      funnel[RELEASE_STATUS.queued] +
      funnel[RELEASE_STATUS.downloading],
    total,
  };

  const downloadErrors = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM releases
         WHERE in_collection = 1 AND status = ? AND ${IS_DOWNLOAD_ERROR_SQL}`,
      )
      .get(RELEASE_STATUS.failed) as { n: number }
  ).n;
  const searchErrors = funnel[RELEASE_STATUS.failed] - downloadErrors;

  const failureReasonRows = db
    .prepare(
      `SELECT failure_reason AS reason, COUNT(*) AS n
       FROM releases
       WHERE in_collection = 1 AND status = ?
       GROUP BY failure_reason
       ORDER BY n DESC, failure_reason`,
    )
    .all(RELEASE_STATUS.failed) as { reason: FailureReason | null; n: number }[];

  const genreStatusRows = db
    .prepare(
      `SELECT t.value AS genre, r.status AS status, COUNT(*) AS n
       FROM releases r, json_each(r.genres) AS t
       WHERE r.in_collection = 1
       GROUP BY t.value, r.status`,
    )
    .all() as { genre: string; status: ReleaseStatus; n: number }[];

  const genreMap = new Map<string, Map<string, number>>();
  for (const row of genreStatusRows) {
    let statusMap = genreMap.get(row.genre);
    if (statusMap === undefined) {
      statusMap = new Map();
      genreMap.set(row.genre, statusMap);
    }
    statusMap.set(row.status, row.n);
  }

  const ungenreStatusRows = db
    .prepare(
      `SELECT status, COUNT(*) AS n
       FROM releases
       WHERE in_collection = 1
         AND (genres IS NULL OR trim(genres) = '' OR genres = '[]')
       GROUP BY status`,
    )
    .all() as { status: ReleaseStatus; n: number }[];

  let ungenredTotal = 0;
  const ungenreByStatus = new Map<string, number>();
  for (const row of ungenreStatusRows) {
    ungenreByStatus.set(row.status, row.n);
    ungenredTotal += row.n;
  }

  const genreEntries: { genre: string; inCollection: number }[] = [];
  for (const [genre, statusMap] of genreMap) {
    let inCollection = 0;
    for (const n of statusMap.values()) inCollection += n;
    genreEntries.push({ genre, inCollection });
  }
  genreEntries.sort((a, b) => b.inCollection - a.inCollection || a.genre.localeCompare(b.genre));
  const topGenres = genreEntries.slice(0, GENRE_ROW_LIMIT);
  const genres: StatisticsGenreRow[] = topGenres.map(({ genre, inCollection }) =>
    genreRowOf(genre, genreMap.get(genre)!, inCollection),
  );
  if (ungenredTotal > 0) {
    genres.push(genreRowOf(NO_GENRE_LABEL, ungenreByStatus, ungenredTotal));
  }

  const qualityTierRows = db
    .prepare(
      `SELECT c.quality_tier AS tier, COUNT(DISTINCT r.release_id) AS n
       FROM releases r
       INNER JOIN candidates c ON c.release_id = r.release_id AND c.is_chosen = 1
       WHERE r.in_collection = 1 AND r.status = ?
       GROUP BY c.quality_tier
       ORDER BY n DESC, c.quality_tier`,
    )
    .all(RELEASE_STATUS.downloaded) as { tier: string; n: number }[];
  const qualityTiers: StatisticsQualityRow[] = qualityTierRows.map((row) => ({
    tier: row.tier,
    count: row.n,
  }));

  return {
    generatedAt: new Date().toISOString(),
    enrichment: {
      total: enrichmentRow.total,
      withGenres: enrichmentRow.with_genres,
      withCover: enrichmentRow.with_cover,
      syncedFromDiscogs: enrichmentRow.synced,
    },
    funnel,
    rates,
    accounting,
    failures: {
      downloadErrors,
      searchErrors,
      byReason: failureReasonRows.map((row) => ({ reason: row.reason, count: row.n })),
    },
    genres,
    ungenredTotal,
    qualityTiers,
  };
};
