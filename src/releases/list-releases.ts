import type { DatabaseSync } from "node:sqlite";

import { parseStringArray } from "../db/json-array.ts";
import { DOWNLOAD_STATE, type DownloadState, RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";
import { earliestMovesOnByRelease, type MovesOn, type QueuedMovesOn } from "../downloads/moves-on.ts";
import { telemetryFor, type Telemetry } from "../downloads/telemetry-store.ts";
import { etaSecondsOf } from "../downloads/transfer-progress.ts";
import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { isBelowFloor, tierLabelOf, type QualityTier } from "../search/audio.ts";
import { rankedRowsByRelease, type CandidateRow } from "../search/ranked-candidates.ts";
import { albumTrackCoverageFor, shortAlbumReleaseIds, type AlbumTrackCoverage } from "../library/album-coverage.ts";
import {
  incompleteAlbumOptInCandidateIds,
  incompleteAlbumReleaseIds,
  incompleteAlbumTableIds,
  incompleteAlbumTableIdsMemo,
} from "./incomplete-album.ts";
import { isContested } from "../search/resolution.ts";
import { loadAutoRetrySettings } from "../settings/auto-retry-settings.ts";
import { loadMatchSettings } from "../settings/match-settings.ts";
import { FAILURE_KIND, IS_DOWNLOAD_ERROR_SQL, type FailureKind } from "./failure-kind.ts";
import { FAILURE_REASON, type FailureReason } from "./failure-reason.ts";
import {
  inboxLaneClauses,
  isInboxLane,
  type InboxCounts,
  type InboxLane,
} from "./inbox-lanes.ts";
import { gapReadinessForReleaseIds } from "./gap-readiness.ts";
import { nextForIncompleteGap } from "./incomplete-lane-next.ts";
import { computeNextAction, type NextAction } from "./next-action.ts";
import type { GapReadiness } from "./gap-readiness.ts";
import { registerCachedReadInvalidator } from "../live/events.ts";

// A decade is identified by its first year (1980 = 1980-1989), or "unknown" for releases without a year.
export type DecadeFilter = number | "unknown";

// Download progress across all files of a release, from the latest poll of slskd.
export type ReleaseProgress = {
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
  speedBps: number;
  // Seconds until the queued and downloading files are done. Null while no speed is measured.
  etaSeconds: number | null;
};

export type ReleaseListItem = {
  releaseId: number;
  catalogNumber: string;
  artist: string;
  artistNormalized: string;
  title: string;
  label: string | null;
  format: string | null;
  releasedYear: number | null;
  rating: number | null;
  // Discogs genres and styles, empty when the release has not been enriched yet.
  genres: string[];
  styles: string[];
  // Small cover image for the row. Null when the release has not been enriched or has no artwork.
  thumbUrl: string | null;
  status: ReleaseStatus;
  statusMessage: string | null;
  libraryPath: string | null;
  // The query text of the most recent search for this release, or null if it was never searched.
  lastSearchQuery: string | null;
  // True when the newest completed search found candidates. Review is only useful then.
  hasCandidates: boolean;
  // True when the release's best candidate sits below the quality floor from Settings, so Download best leaves it alone.
  allCandidatesBelowFloor: boolean;
  // A candidate in another quality tier holds more files than the best one, so the row must ask which trade-off
  // the user wants instead of sending the best candidate (see src/search/resolution.ts).
  hasContestedCandidates: boolean;
  // Null when the release has no download rows.
  progress: ReleaseProgress | null;
  // The earliest deadline among the release's queued files. Null when none is queued.
  movesOn: MovesOn | null;
  // Set only for failed releases: a download error or a search error. Null for every other status.
  failureKind: FailureKind | null;
  failureReason: FailureReason | null;
  autoRetryCount: number;
  autoRetriedAt: string | null;
  // Set when the release is on the Discogs wantlist, with the date it was added there.
  wantlistAddedAt: string | null;
  next: NextAction;
  // Still missing lane only: true when the release is on the backlog (partial mix, cherry-pick or an explicit add),
  // false for a short album the lane lists because it could be added. Undefined outside that lane.
  incompleteBacklog?: boolean;
  gapReadiness?: GapReadiness;
};

export type ListReleasesQuery = {
  status?: ReleaseStatus;
  // Several statuses at once (the Downloads view). Wins over status when both are set.
  statuses?: ReleaseStatus[];
  q?: string;
  decades?: DecadeFilter[];
  // Discogs genres. A release matches when it has any of them.
  genres?: string[];
  // Discogs styles, the finer level under a genre ("Deep House" under "Electronic"). Same OR semantics.
  styles?: string[];
  // "A" to "Z", or "#" for artists that do not start with a letter.
  letter?: string;
  // Artist is the default. "added" is the order records were added to the collection.
  sort?: SortKey;
  limit: number;
  offset: number;
  // Genre/style/decade facet counts cost extra reads. Waiting and status-only views can skip them.
  includeFacets?: boolean;
  // Needs you and Handling lists. Ignores status/statuses when set.
  lane?: InboxLane;
  // Hunt search queue: search_queued, searching, and plain candidates_found only. Contested and below-floor copies live under Needs you.
  huntQueue?: boolean;
  // Only albums on disk that are short of their stored tracklist. Driven by ?coverage=short; the Collection's
  // "N short" tab is the way in, and it reopens no lane.
  shortAlbumsOnly?: boolean;
  // Ask for the short-album count. Off by default because it is a full coverage pass over the library, and the
  // list is re-read on every filter change while the count only moves when an album is filed.
  includeShortCount?: boolean;
  // The wantlist scope: list the records on the Discogs wantlist instead of the collection. Absent is the
  // collection, so every existing caller keeps its behavior.
  wantlist?: boolean;
};

const LIVE_DOWNLOAD_LANE_BLOCKLIST: ReadonlySet<InboxLane> = new Set([
  "library",
  "search_failed",
  "download_gave_up",
  "handling",
  "contested",
  "below_floor",
  "searched_no_match",
]);

type WaitingLaneSnapshot = {
  below: Set<number>;
  belowDetails: Map<number, string>;
  contested: Set<number>;
  contestDetails: Map<number, string>;
  missingTracklists: number[];
};

// Failed and Needs-you lanes never show transfer progress or queue countdowns — skip Redis and hedge scans on list reads.
export const listReleasesNeedsLiveDownloads = (query: ListReleasesQuery): boolean => {
  if (query.lane !== undefined && LIVE_DOWNLOAD_LANE_BLOCKLIST.has(query.lane)) return false;
  if (query.status === RELEASE_STATUS.failed) return false;
  const statuses = query.statuses;
  if (statuses !== undefined && statuses.length > 0 && statuses.every((status) => status === RELEASE_STATUS.failed)) {
    return false;
  }
  return true;
};

const HUNT_QUEUE_STATUSES: readonly ReleaseStatus[] = [
  RELEASE_STATUS.search_queued,
  RELEASE_STATUS.searching,
  RELEASE_STATUS.candidates_found,
];

const isHuntQueueItem = (item: ReleaseListItem): boolean => {
  if (item.status === RELEASE_STATUS.search_queued || item.status === RELEASE_STATUS.searching) return true;
  if (item.status === RELEASE_STATUS.candidates_found) {
    return !item.allCandidatesBelowFloor && !item.hasContestedCandidates;
  }
  return false;
};

export type SortKey = "artist" | "title" | "year" | "added" | "in_library" | "searched" | "updated";

// Looked up, never interpolated: a caller's string can never reach the SQL.
export const SORT_KEYS: readonly SortKey[] = [
  "artist",
  "title",
  "year",
  "added",
  "in_library",
  "searched",
  "updated",
];

export const isSortKey = (value: unknown): value is SortKey =>
  typeof value === "string" && (SORT_KEYS as readonly string[]).includes(value);

const LAST_SEARCHED_AT_SQL =
  "(SELECT MAX(COALESCE(s.finished_at, s.started_at)) FROM searches s WHERE s.release_id = releases.release_id)";

const ORDER_BY: Record<SortKey, string> = {
  artist: "artist_normalized COLLATE NOCASE, title COLLATE NOCASE, release_id",
  title: "title COLLATE NOCASE, artist_normalized COLLATE NOCASE, release_id",
  // SQLite sorts NULLs first; the explicit flag keeps unknown years at the end.
  year: "released_year IS NULL, released_year DESC, artist_normalized COLLATE NOCASE, release_id",
  added: "date_added IS NULL, date_added DESC, artist_normalized COLLATE NOCASE, release_id",
  in_library: "in_library_at IS NULL, in_library_at DESC, artist_normalized COLLATE NOCASE, release_id",
  searched: `${LAST_SEARCHED_AT_SQL} IS NULL, ${LAST_SEARCHED_AT_SQL} DESC, artist_normalized COLLATE NOCASE, release_id`,
  updated: "updated_at DESC, artist_normalized COLLATE NOCASE, release_id",
};

const orderByOf = (sort: SortKey | undefined): string => ORDER_BY[sort ?? "artist"];

export type HuntQueueCounts = {
  ready: number;
  queued: number;
  searching: number;
};

export type ListReleasesResult = {
  items: ReleaseListItem[];
  // Matches all filters, for paging.
  total: number;
  // Present on huntQueue list reads — same buckets as the Search queue tabs.
  huntQueueCounts?: HuntQueueCounts;
  // Releases among the page whose completeness the peer median flagged but no stored Discogs tracklist settles yet.
  // The route fetches these in the background; nothing is returned to the browser about them.
  missingTracklists: number[];
  // Counts per status across the whole collection, ignoring all filters.
  counts: Record<ReleaseStatus, number>;
  // Albums on disk that are short of their stored tracklist, ignoring all filters. Same membership rule as
  // ?coverage=short, so the count and the list cannot disagree. Present only on Collection list reads: the lane
  // views (Needs you, hunt queue) do not render the Collection tabs, and a full coverage pass there is waste.
    shortAlbumCount?: number;  // Counts per decade ("1980", "unknown") for the status and search filters, ignoring the decade filter.
  decadeCounts: Record<string, number>;
  // Counts per genre, ignoring the genre filter itself so the row does not collapse to what is selected.
  genreCounts: Record<string, number>;
  // Counts per style, ignoring the style filter for the same reason.
  styleCounts: Record<string, number>;
  collectionTotal: number;
  // Records on the Discogs wantlist, owned or not. Reported beside the record total, never folded into it: a want
  // is not a record the user holds (R11, R19). Optional because the lane builders below do not compute it; the
  // route fills it for the library list, which is the only place the scope switch renders.
  wantlistTotal?: number;
  // Status counts within the wantlist, for the scope's own tabs. The collection counts above never describe it, so
  // the two are kept apart rather than one being reused for both.
  wantlistCounts?: Record<ReleaseStatus, number>;
  // Still missing lane only: the releases on the backlog, so the browser can mark the shorts it offers to add.
  // The rail count stays backlog-only; `total` above counts every row the table shows.
  incompleteBacklog?: Set<number>;
};

type ReleaseRow = {
  release_id: number;
  catalog_number: string;
  artist: string;
  artist_normalized: string;
  title: string;
  label: string | null;
  format: string | null;
  released_year: number | null;
  rating: number | null;
  // JSON arrays, or null on a release that has not been enriched.
  genres: string | null;
  styles: string | null;
  thumb_url: string | null;
  status: ReleaseStatus;
  status_message: string | null;
  library_path: string | null;
  failure_reason: string | null;
  auto_retry_count: number;
  auto_retried_at: string | null;
  // The wantlist entry's date_added, or null. Non-null means the row is on the Discogs wantlist (owned or not).
  wantlist_added_at: string | null;
  // The stored Discogs tracklist, so the row can judge how much of the album is on disk without a second read.
  tracklist: string | null;
  last_search_query: string | null;
  has_candidates: number;
  is_download_error: number;
};

type Clause = { sql: string; params: (string | number)[] };

const DECADE_BUCKET_SQL =
  "CASE WHEN released_year IS NULL THEN 'unknown' ELSE CAST(released_year / 10 * 10 AS TEXT) END";

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (char) => `\\${char}`);

const emptyStatusCounts = (): Record<ReleaseStatus, number> =>
  Object.fromEntries(
    Object.values(RELEASE_STATUS).map((status) => [status, 0]),
  ) as Record<ReleaseStatus, number>;

const statusClause = (query: Pick<ListReleasesQuery, "status" | "statuses">): Clause[] => {
  if (query.statuses !== undefined && query.statuses.length > 0) {
    const marks = query.statuses.map(() => "?").join(", ");
    return [{ sql: `status IN (${marks})`, params: [...query.statuses] }];
  }
  return query.status === undefined ? [] : [{ sql: "status = ?", params: [query.status] }];
};

const searchClause = (q: string | undefined): Clause[] => {
  const search = q?.trim() ?? "";
  if (search === "") return [];
  const pattern = `%${escapeLike(search)}%`;
  return [
    {
      sql: "(artist LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR catalog_number LIKE ? ESCAPE '\\' OR label LIKE ? ESCAPE '\\')",
      params: [pattern, pattern, pattern, pattern],
    },
  ];
};

// Matches the first character of the artist, the same text the list is sorted by.
const letterClause = (letter: string | undefined): Clause[] => {
  if (letter === undefined) return [];
  if (letter === "#") return [{ sql: "UPPER(SUBSTR(artist_normalized, 1, 1)) NOT BETWEEN 'A' AND 'Z'", params: [] }];
  return [{ sql: "UPPER(SUBSTR(artist_normalized, 1, 1)) = ?", params: [letter] }];
};

const decadeClause = (decades: DecadeFilter[] | undefined): Clause[] => {
  if (decades === undefined || decades.length === 0) return [];
  const parts = decades.map((decade): Clause => {
    if (decade === "unknown") return { sql: "released_year IS NULL", params: [] };
    return { sql: "(released_year >= ? AND released_year < ?)", params: [decade, decade + 10] };
  });
  return [
    {
      sql: `(${parts.map((part) => part.sql).join(" OR ")})`,
      params: parts.flatMap((part) => part.params),
    },
  ];
};

// Genres and styles are JSON arrays (see src/db/schema.ts). json_each yields no rows for NULL, so an unenriched
// release simply never matches, and a value nothing has returns an empty list rather than an error.
// The column name is a literal from our own code, never a caller's string.
const tagClause = (column: "genres" | "styles", values: string[] | undefined): Clause[] => {
  if (values === undefined || values.length === 0) return [];
  const marks = values.map(() => "?").join(", ");
  return [
    {
      sql: `EXISTS (SELECT 1 FROM json_each(releases.${column}) AS t WHERE t.value IN (${marks}))`,
      params: [...values],
    },
  ];
};

const whereOf = (clauses: Clause[]): { where: string; params: (string | number)[] } => {
  if (clauses.length === 0) return { where: "", params: [] };
  return {
    where: `WHERE ${clauses.map((clause) => clause.sql).join(" AND ")}`,
    params: clauses.flatMap((clause) => clause.params),
  };
};

const RELEASE_PAGE_COLUMNS = `
  release_id, catalog_number, artist, artist_normalized, title, label, format,
  released_year, rating, genres, styles, thumb_url, status, status_message, library_path,
  failure_reason, auto_retry_count, auto_retried_at, wantlist_added_at, tracklist
`;

// Correlated subqueries on the full releases table run once per row before LIMIT, which is painfully slow
// on a large collection. Page first, then join search metadata for those ids only.
//
// The id list is repeated in the joins on purpose: grouping `searches` under a join to the page made SQLite
// aggregate every release's whole search history first, then throw most of it away (a flat ~85 ms on each read, on
// 54k search rows). With the page ids named inside the aggregate, it reads one index range per row on the page.
const PAGE_IDS_SQL = (filtered: { where: string }, sort: SortKey | undefined): string =>
  `SELECT release_id FROM releases ${filtered.where} ORDER BY ${orderByOf(sort)} LIMIT ? OFFSET ?`;

const listPageRows = (
  db: DatabaseSync,
  filtered: { where: string; params: (string | number)[] },
  sort: SortKey | undefined,
  limit: number,
  offset: number,
): Omit<ReleaseRow, "is_download_error">[] => {
  const pageIds = PAGE_IDS_SQL(filtered, sort);
  return db
    .prepare(
      `SELECT page.*,
              latest.query AS last_search_query,
              CASE WHEN has_cand.release_id IS NOT NULL THEN 1 ELSE 0 END AS has_candidates
       FROM (
         SELECT ${RELEASE_PAGE_COLUMNS}
         FROM releases
         ${filtered.where}
         ORDER BY ${orderByOf(sort)}
         LIMIT ? OFFSET ?
       ) AS page
       LEFT JOIN (
         SELECT s.release_id, s.query
         FROM searches s
         INNER JOIN (
           SELECT release_id, MAX(id) AS max_id FROM searches
           WHERE release_id IN (${pageIds})
           GROUP BY release_id
         ) latest_ids ON latest_ids.max_id = s.id
       ) latest ON latest.release_id = page.release_id
       LEFT JOIN (
         SELECT DISTINCT c.release_id
         FROM candidates c
         INNER JOIN searches s ON s.id = c.search_id
         WHERE s.state = 'completed' AND c.release_id IN (${pageIds})
       ) has_cand ON has_cand.release_id = page.release_id`,
    )
    .all(
      ...filtered.params,
      limit,
      offset,
      ...filtered.params,
      limit,
      offset,
      ...filtered.params,
      limit,
      offset,
    ) as Omit<ReleaseRow, "is_download_error">[];
};

// Only failed rows need this, and only to tell a download error from a search error.
const downloadErrorsOf = (db: DatabaseSync, releaseIds: readonly number[]): Set<number> => {
  if (releaseIds.length === 0) return new Set();
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT r.release_id
       FROM releases r
       WHERE r.release_id IN (${marks})
         AND EXISTS (SELECT 1 FROM downloads d WHERE d.release_id = r.release_id)
         AND COALESCE(
           (SELECT s.state FROM searches s
            WHERE s.id = (SELECT MAX(s2.id) FROM searches s2 WHERE s2.release_id = r.release_id)),
           ''
         ) = 'completed'`,
    )
    .all(...releaseIds) as { release_id: number }[];
  return new Set(rows.map((row) => row.release_id));
};

// One entry per distinct value across the matching releases, most common first.
// Memoised on its WHERE clause: the facet strip only changes when a release does, and a navigation reads the same
// clause several times (Collection -> Hunt -> Collection, and the shell's refresh behind it). The three json_each
// scans are ~8 ms of the ~25 ms a list read costs, so an unbounded Collection read is answered from the last one.
const FACET_MEMO_TTL_MS = 15_000;
const facetMemo = new Map<string, { at: number; value: Record<string, number> }>();
const FACET_MEMO_LIMIT = 40;

const clearFacetMemo = (): void => {
  facetMemo.clear();
};

registerCachedReadInvalidator(clearFacetMemo);

const facetCounts = (
  db: DatabaseSync,
  column: "genres" | "styles",
  where: { where: string; params: (string | number)[] },
): Record<string, number> => {
  const key = `${column}|${where.where}|${JSON.stringify(where.params)}`;
  const now = Date.now();
  const hit = facetMemo.get(key);
  if (hit !== undefined && now - hit.at < FACET_MEMO_TTL_MS) return hit.value;
  const rows = db
    .prepare(
      `SELECT t.value AS value, COUNT(*) AS n
       FROM releases, json_each(releases.${column}) AS t
       ${where.where}
       GROUP BY t.value
       ORDER BY n DESC, t.value`,
    )
    .all(...where.params) as { value: string; n: number }[];
  const value = Object.fromEntries(rows.map((row) => [row.value, row.n]));
  facetMemo.delete(key);
  facetMemo.set(key, { at: now, value });
  if (facetMemo.size > FACET_MEMO_LIMIT) facetMemo.delete(facetMemo.keys().next().value as string);
  return value;
};

type ProgressFileRow = {
  id: number;
  release_id: number;
  state: DownloadState;
  size: number;
  slskd_batch_id: string | null;
};

type ProgressTotals = {
  filesTotal: number;
  filesDone: number;
  bytesDone: number;
  bytesTotal: number;
  bytesRemaining: number;
  speedBps: number;
};

// Live bytes and speed come from telemetry, so the totals are summed here. A finished file counts as whole.
// Only queued and downloading files count toward the remaining bytes.
// A superseded file is not part of the release's progress: its copy was replaced by another source.
const progressFor = (
  db: DatabaseSync,
  releaseIds: number[],
  telemetry: Map<number, Telemetry>,
): Map<number, ReleaseProgress> => {
  if (releaseIds.length === 0) return new Map();
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT d.id, d.release_id, d.state, cf.size, d.slskd_batch_id
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.release_id IN (${marks}) AND d.state <> 'superseded'`,
    )
    .all(...releaseIds) as ProgressFileRow[];

  const totals = new Map<number, ProgressTotals>();
  for (const row of rows) {
    const sum = totals.get(row.release_id) ?? {
      filesTotal: 0,
      filesDone: 0,
      bytesDone: 0,
      bytesTotal: 0,
      bytesRemaining: 0,
      speedBps: 0,
    };
    const completed = row.state === DOWNLOAD_STATE.completed;
    const sample = telemetryFor(telemetry, row.id, row.slskd_batch_id);
    const bytes = completed ? row.size : (sample?.bytesTransferred ?? 0);
    sum.filesTotal += 1;
    sum.filesDone += completed ? 1 : 0;
    sum.bytesDone += bytes;
    sum.bytesTotal += row.size;
    if (row.state === DOWNLOAD_STATE.queued || row.state === DOWNLOAD_STATE.downloading) {
      sum.bytesRemaining += row.size - bytes;
    }
    if (row.state === DOWNLOAD_STATE.downloading) sum.speedBps += sample?.speedBps ?? 0;
    totals.set(row.release_id, sum);
  }

  return new Map(
    [...totals].map(([releaseId, sum]) => [
      releaseId,
      {
        filesDone: sum.filesDone,
        filesTotal: sum.filesTotal,
        bytesDone: sum.bytesDone,
        bytesTotal: sum.bytesTotal,
        speedBps: sum.speedBps,
        // etaSecondsOf(size, bytes, speed) is (size - bytes) / speed, so the remaining bytes go in as the size.
        etaSeconds: etaSecondsOf(sum.bytesRemaining, 0, sum.speedBps > 0 ? sum.speedBps : null),
      },
    ]),
  );
};

// Releases among ids whose rank-1 candidate in the newest completed search sits below the quality floor from Settings.
// Rank 1 is the source Download best would send, so this is exactly the set the bulk action leaves alone on quality.
// Asking "is every candidate below the floor" instead let one single-file wav from a demoted peer clear the flag,
// and the row then offered a Download button the bulk refused (Juniper - Theories EP). A release with no candidates
// is left out: there is nothing to flag. Empty when no floor is set.
// offlinePeers are skipped exactly as the bulk skips them, so the flag names the source the bulk would really send.
export const belowFloorOnly = (
  db: DatabaseSync,
  releaseIds: number[],
  offlinePeers: ReadonlySet<string> = new Set(),
): Set<number> => belowFloorDetail(db, releaseIds, offlinePeers).below;

// The same walk, keeping the tier it found: a row that says "the best is Low MP3" is worth more than one that
// repeats its lane's title.
const belowFloorDetailFromRanked = (
  db: DatabaseSync,
  ranked: Map<number, CandidateRow[]>,
  offlinePeers: ReadonlySet<string>,
): { below: Set<number>; details: Map<number, string> } => {
  const { tierOrder, floorTier } = loadMatchSettings(db);
  const below = new Set<number>();
  const details = new Map<number, string>();
  if (floorTier === null) return { below, details };
  for (const [releaseId, candidates] of ranked) {
    const best = candidates.find((candidate) => !offlinePeers.has(candidate.peer_username));
    if (best !== undefined && isBelowFloor(tierOrder, best.quality_tier as QualityTier, floorTier)) {
      below.add(releaseId);
      details.set(releaseId, `The best source is ${tierLabelOf(best.quality_tier)}`);
    }
  }
  return { below, details };
};

const belowFloorDetail = (
  db: DatabaseSync,
  releaseIds: number[],
  offlinePeers: ReadonlySet<string> = new Set(),
): { below: Set<number>; details: Map<number, string> } => {
  if (releaseIds.length === 0) return { below: new Set(), details: new Map() };
  return belowFloorDetailFromRanked(db, rankedRowsByRelease(db, releaseIds), offlinePeers);
};

// Track counts of the given releases, from the tracklists already stored, in one query. A release never fetched is
// absent from the map, which is what tells the caller it has to ask Discogs. An empty stored tracklist ("[]", a
// release Discogs has no tracks for) is left out too: zero is not a count to judge a folder against.
const tracklistLengthsOf = (db: DatabaseSync, releaseIds: number[]): Map<number, number> => {
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT release_id, tracklist FROM releases WHERE release_id IN (${marks})`)
    .all(...releaseIds) as { release_id: number; tracklist: string | null }[];
  const lengths = new Map<number, number>();
  for (const row of rows) {
    const tracklist = readStoredTracklist(row.tracklist);
    if (tracklist !== null && tracklist.length > 0) lengths.set(row.release_id, tracklist.length);
  }
  return lengths;
};

// Releases whose rank-1 candidate is short of files another candidate holds in another quality tier, using the
// same ranking and the same isContested rule the dialog uses. Never a second rule in SQL: an earlier attempt at one
// found 8 of the 11 releases the real rule flags, which is the kind of drift that silently sends the wrong folder.
//
// The peer median is only the cheap filter. Any release it flags is asked about the release's own Discogs tracklist,
// because a peer sharing a longer edition of the same record inflates the median: the 12" of a 7" holds an extra
// acapella, which made a complete 2-track single look one file short. A release whose tracklist is stored is
// re-judged on its real track count, and the ones without one are returned as missing so the caller can fetch them
// once and let the next read settle them.
const contestedOnlyFromRanked = (
  db: DatabaseSync,
  ranked: Map<number, CandidateRow[]>,
): { contested: Set<number>; details: Map<number, string>; missingTracklists: number[] } => {
  const flagged = [...ranked].filter(([, candidates]) => isContested(candidates[0], candidates));
  if (flagged.length === 0) return { contested: new Set(), details: new Map(), missingTracklists: [] };

  const lengths = tracklistLengthsOf(
    db,
    flagged.map(([releaseId]) => releaseId),
  );
  const contested = new Set<number>();
  const details = new Map<number, string>();
  const missingTracklists: number[] = [];
  for (const [releaseId, candidates] of flagged) {
    const trackCount = lengths.get(releaseId) ?? null;
    if (trackCount === null) {
      missingTracklists.push(releaseId);
      contested.add(releaseId);
    } else if (isContested(candidates[0], candidates, trackCount)) {
      contested.add(releaseId);
    }
    if (contested.has(releaseId)) {
      const detail = contestDetailOf(candidates);
      if (detail !== null) details.set(releaseId, detail);
    }
  }
  return { contested, details, missingTracklists };
};

const contestedOnly = (
  db: DatabaseSync,
  releaseIds: number[],
): { contested: Set<number>; details: Map<number, string>; missingTracklists: number[] } => {
  if (releaseIds.length === 0) return { contested: new Set(), details: new Map(), missingTracklists: [] };
  return contestedOnlyFromRanked(db, rankedRowsByRelease(db, releaseIds));
};

const waitingCandidatesReleaseIds = (db: DatabaseSync): number[] => {
  const found = (
    db
      .prepare("SELECT release_id FROM releases WHERE in_collection = 1 AND status = ?")
      .all(RELEASE_STATUS.candidates_found) as { release_id: number }[]
  ).map((row) => row.release_id);
  // A stopped download still has the same hunt results. Needs-you contested/below would otherwise hide it.
  const failedPick = (
    db
      .prepare(
        `SELECT release_id FROM releases WHERE in_collection = 1 AND status = ?
         AND ${IS_DOWNLOAD_ERROR_SQL} AND (failure_reason IS NULL OR failure_reason <> ?)`,
      )
      .all(RELEASE_STATUS.failed, FAILURE_REASON.library_move) as { release_id: number }[]
  ).map((row) => row.release_id);
  return [...new Set([...found, ...failedPick])];
};

// One ranked pass for below-floor and contested lanes (shared by inbox counts and Needs-you lists).
const waitingLaneSnapshot = (db: DatabaseSync, offlinePeers: ReadonlySet<string>): WaitingLaneSnapshot => {
  const waitingIds = waitingCandidatesReleaseIds(db);
  const ranked = rankedRowsByRelease(db, waitingIds);
  const belowPart = belowFloorDetailFromRanked(db, ranked, offlinePeers);
  const contestedPart = contestedOnlyFromRanked(db, ranked);
  return {
    below: belowPart.below,
    belowDetails: belowPart.details,
    contested: contestedPart.contested,
    contestDetails: contestedPart.details,
    missingTracklists: contestedPart.missingTracklists,
  };
};

// The snapshot above ranks every waiting release: ~100 ms on a 2,000-record collection, and the shell asks for it
// on load, on every nav and from every inbox count. It only moves when a search, download or tracklist write lands,
// and those all call invalidateWaitingLaneSnapshot, so one read per change is enough at any number of tabs.
// The key covers everything else it depends on: the match floor and the peers being skipped right now.
// Keyed by store as well as settings: tests open a fresh in-memory database per case, and a value from the
// previous one would answer for rows it never saw.
let waitingSnapshotMemo: { db: DatabaseSync; key: string; value: WaitingLaneSnapshot } | null = null;

const invalidateWaitingLaneSnapshot = (): void => {
  waitingSnapshotMemo = null;
};

registerCachedReadInvalidator(invalidateWaitingLaneSnapshot);

const memoizedWaitingLaneSnapshot = (
  db: DatabaseSync,
  offlinePeers: ReadonlySet<string>,
): WaitingLaneSnapshot => {
  const { tierOrder, floorTier } = loadMatchSettings(db);
  const key = JSON.stringify([floorTier, tierOrder, [...offlinePeers].sort()]);
  if (waitingSnapshotMemo !== null && waitingSnapshotMemo.db === db && waitingSnapshotMemo.key === key) {
    return waitingSnapshotMemo.value;
  }
  const value = waitingLaneSnapshot(db, offlinePeers);
  waitingSnapshotMemo = { db, key, value };
  return value;
};

const sortedReleaseIdsPage = (
  db: DatabaseSync,
  releaseIds: number[],
  sort: SortKey | undefined,
  limit: number,
  offset: number,
): number[] => {
  if (releaseIds.length === 0) return [];
  const marks = releaseIds.map(() => "?").join(", ");
  const sorted = (
    db
      .prepare(`SELECT release_id FROM releases WHERE release_id IN (${marks}) ORDER BY ${orderByOf(sort)}`)
      .all(...releaseIds) as { release_id: number }[]
  ).map((row) => row.release_id);
  return sorted.slice(offset, offset + limit);
};

// Which two sources disagree, in the row's own terms. Every contested release otherwise reads the same sentence as
// its lane title, which tells the reader nothing about the release they are looking at.
const contestDetailOf = (ranked: readonly { quality_tier: string; file_count: number }[]): string | null => {
  const [top] = ranked;
  if (top === undefined) return null;
  const fuller = ranked.find((row) => row.quality_tier !== top.quality_tier && row.file_count > top.file_count);
  if (fuller === undefined) return null;
  const tracks = (count: number): string => `${count} ${count === 1 ? "track" : "tracks"}`;
  return `${tierLabelOf(top.quality_tier)} has ${tracks(top.file_count)}, ${tierLabelOf(fuller.quality_tier)} has ${fuller.file_count}`;
};

const huntQueueMembers = (
  db: DatabaseSync,
  offlinePeers: ReadonlySet<string>,
): { ids: number[]; counts: HuntQueueCounts } => {
  const queuedIds = (
    db
      .prepare("SELECT release_id FROM releases WHERE in_collection = 1 AND status = ?")
      .all(RELEASE_STATUS.search_queued) as { release_id: number }[]
  ).map((row) => row.release_id);
  const searchingIds = (
    db
      .prepare("SELECT release_id FROM releases WHERE in_collection = 1 AND status = ?")
      .all(RELEASE_STATUS.searching) as { release_id: number }[]
  ).map((row) => row.release_id);
  const candidateIds = (
    db
      .prepare("SELECT release_id FROM releases WHERE in_collection = 1 AND status = ?")
      .all(RELEASE_STATUS.candidates_found) as { release_id: number }[]
  ).map((row) => row.release_id);
  const below = belowFloorOnly(db, candidateIds, offlinePeers);
  const { contested } = contestedOnly(db, candidateIds);
  const readyIds: number[] = [];
  for (const releaseId of candidateIds) {
    if (!below.has(releaseId) && !contested.has(releaseId)) readyIds.push(releaseId);
  }
  return {
    ids: [...queuedIds, ...searchingIds, ...readyIds],
    counts: {
      queued: queuedIds.length,
      searching: searchingIds.length,
      ready: readyIds.length,
    },
  };
};

export const huntQueueTotal = (db: DatabaseSync, offlinePeers: ReadonlySet<string>): number => {
  const { counts } = huntQueueMembers(db, offlinePeers);
  return counts.queued + counts.searching + counts.ready;
};

// A downloaded release is the only one whose library count is worth reading: the rest have nothing on disk yet.
// Asking for the whole page would be wasted queries on a list of queued searches.
const coveredPages = (rows: readonly ReleaseRow[]): number[] =>
  rows.filter((row) => row.status === RELEASE_STATUS.downloaded).map((row) => row.release_id);

// Short albums whose album length is unknown: the count on disk is below what the best source holds, but with no
// tracklist there is no denominator, so the row can only say "2 tracks". The caller fetches these the same way it
// already fetches the contested ones, and the next read names the real length.
const needTracklist = (db: DatabaseSync, rows: readonly ReleaseRow[]): number[] => {
  const candidates = rows.filter(
    (row) =>
      row.status === RELEASE_STATUS.downloaded &&
      readStoredTracklist(row.tracklist) === null &&
      row.library_path !== null,
  );
  if (candidates.length === 0) return [];
  const marks = candidates.map(() => "?").join(", ");
  const holdings = db
    .prepare(
      `SELECT r.release_id,
              (SELECT COUNT(*) FROM library_files lf WHERE lf.release_id = r.release_id) AS on_disk,
              (SELECT MAX(c.file_count) FROM candidates c
                WHERE c.release_id = r.release_id
                  AND c.search_id = (SELECT MAX(s.id) FROM searches s
                                      WHERE s.release_id = c.release_id AND s.state = 'completed')) AS best_source
       FROM releases r WHERE r.release_id IN (${marks})`,
    )
    .all(...candidates.map((row) => row.release_id)) as {
    release_id: number;
    on_disk: number;
    best_source: number | null;
  }[];
  return holdings
    .filter((row) => row.best_source !== null && row.on_disk > 0 && row.on_disk < row.best_source)
    .map((row) => row.release_id);
};

const toItem = (
  row: ReleaseRow,
  progress: ReleaseProgress | null,
  movesOn: MovesOn | null,
  allCandidatesBelowFloor: Set<number>,
  contested: Set<number>,
  candidateNotes: Map<number, string>,
  incompleteAlbum: ReadonlySet<number> = new Set(),
  albumCoverage: Map<number, AlbumTrackCoverage> = new Map(),
): ReleaseListItem => ({
  releaseId: row.release_id,
  catalogNumber: row.catalog_number,
  artist: row.artist,
  artistNormalized: row.artist_normalized,
  title: row.title,
  label: row.label,
  format: row.format,
  releasedYear: row.released_year,
  rating: row.rating,
  genres: parseStringArray(row.genres),
  styles: parseStringArray(row.styles),
  thumbUrl: row.thumb_url,
  status: row.status,
  statusMessage: row.status_message,
  libraryPath: row.library_path,
  lastSearchQuery: row.last_search_query,
  hasCandidates: row.has_candidates === 1,
  allCandidatesBelowFloor: allCandidatesBelowFloor.has(row.release_id),
  hasContestedCandidates: contested.has(row.release_id),
  progress,
  movesOn,
  failureKind:
    row.status === RELEASE_STATUS.failed
      ? row.is_download_error === 1
        ? FAILURE_KIND.download
        : FAILURE_KIND.search
      : null,
  failureReason: row.failure_reason as FailureReason | null,
  autoRetryCount: row.auto_retry_count,
  autoRetriedAt: row.auto_retried_at,
  wantlistAddedAt: row.wantlist_added_at,
  next: computeNextAction({
    status: row.status,
    statusMessage: row.status_message,
    hasCandidates: row.has_candidates === 1,
    allCandidatesBelowFloor: allCandidatesBelowFloor.has(row.release_id),
    hasContestedCandidates: contested.has(row.release_id),
    hasIncompleteAlbum: incompleteAlbum.has(row.release_id),
    candidateNote: candidateNotes.get(row.release_id) ?? null,
    failureKind:
      row.status === RELEASE_STATUS.failed
        ? row.is_download_error === 1
          ? FAILURE_KIND.download
          : FAILURE_KIND.search
        : null,
    failureReason: row.failure_reason as FailureReason | null,
    libraryPath: row.library_path,
    filesDone: progress?.filesDone ?? null,
    filesTotal: progress?.filesTotal ?? null,
    coveredTracks: albumCoverage.get(row.release_id)?.covered ?? null,
    albumTracks: albumCoverage.get(row.release_id)?.total ?? null,
  }),
});

// The filter half of a release query. Shared by the list and by the "search everything matching" selector,
// so the two cannot drift (see the plan, KTD7). Not exported as SQL: callers get the clause, not a string to build.
export type SelectionFilter = Pick<
  ListReleasesQuery,
  "status" | "statuses" | "q" | "letter" | "decades" | "genres" | "styles" | "wantlist"
>;

const baseClausesOf = (query: SelectionFilter): Clause[] => [
  ...statusClause(query),
  ...searchClause(query.q),
  ...letterClause(query.letter),
];

// A manual search can name a release the collection does not hold. Its row exists so candidates and downloads have
// somewhere to live, but it is not part of the library: never listed, counted, filtered or bulk-searched.
const IN_COLLECTION = { sql: "in_collection = 1", params: [] } satisfies Clause;

// The Collection tab's "Short albums" count, remembered for a few seconds. The pass behind it measures every
// downloaded album's files against its tracklist (~12 ms at 1,000 albums, the most expensive statement in a list
// read), and a navigation runs one read per view: Collection -> Hunt -> Collection asked for it twice in a second
// for an answer that only changes when an album is filed, which is itself a write that clears the reads cache.
const SHORT_COUNT_TTL_MS = 15_000;
let shortCountMemo: { at: number; count: number } | null = null;

const clearShortCountMemo = (): void => {
  shortCountMemo = null;
};

const shortAlbumCount = (db: DatabaseSync): number => {
  const now = Date.now();
  if (shortCountMemo !== null && now - shortCountMemo.at < SHORT_COUNT_TTL_MS) return shortCountMemo.count;
  const count = shortAlbumReleaseIds(db).length;
  shortCountMemo = { at: now, count };
  return count;
};

registerCachedReadInvalidator(clearShortCountMemo);

// The wantlist scope for the LIST: the records on the Discogs wantlist, owned or not. It replaces IN_COLLECTION
// rather than widening it, matching what the scope switch shows on screen.
const ON_WANTLIST = { sql: "wantlist_added_at IS NOT NULL", params: [] } satisfies Clause;

// The wantlist as a FILTER widens instead of replacing: a hunt scope that includes the wantlist must still hunt
// the collection it already covered, or flipping "Include wantlist" would silently stop hunting everything else
// (R24). A pure want (in_collection = 0 with the flag set) is the only row this adds.
const WITH_WANTLIST = { sql: "(in_collection = 1 OR wantlist_added_at IS NOT NULL)", params: [] } satisfies Clause;

// One switch, read by the list, the facet summary, bulk search and Auto Hunt. Absent means the collection scope,
// so no existing caller changes behavior by omission.
// `replace` is for the library's scope switch, where Wantlist means "show only the wantlist".
const scopeClause = (wantlist: boolean | undefined, mode: "replace" | "widen" = "replace"): Clause =>
  wantlist !== true ? IN_COLLECTION : mode === "widen" ? WITH_WANTLIST : ON_WANTLIST;

// The wantlist's size, for the scope switch. Uses the partial index, so it does not scan the collection.
export const countWantlist = (db: DatabaseSync): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM releases WHERE wantlist_added_at IS NOT NULL").get() as { n: number }).n;

// The wantlist's own status split, for its tabs. Deliberately separate from the collection counts: the same
// "downloaded" means "on disk" here, and reusing the collection's numbers would put 170 above four rows.
export const wantlistStatusCounts = (db: DatabaseSync): Record<ReleaseStatus, number> => {
  const counts = emptyStatusCounts();
  for (const row of db
    .prepare("SELECT status, COUNT(*) AS n FROM releases WHERE wantlist_added_at IS NOT NULL GROUP BY status")
    .all() as { status: ReleaseStatus; n: number }[]) {
    counts[row.status] = row.n;
  }
  return counts;
};

// The selection is a FILTER, so `wantlist` widens (R24). The library list and its facets pass replace explicitly.
export const selectionWhere = (filter: SelectionFilter): { where: string; params: (string | number)[] } =>
  whereOf([
    scopeClause(filter.wantlist, "widen"),
    ...baseClausesOf(filter),
    ...decadeClause(filter.decades),
    ...tagClause("genres", filter.genres),
    ...tagClause("styles", filter.styles),
  ]);

// telemetry holds the live progress of the pending downloads (see readPendingTelemetry).
// movesOn holds the countdown of each queued download (see movesOnByDownload).
// offlinePeers holds the peers currently skipped as offline (see skippedPeersAmong), so the row's quality flag asks
// about the same source Download best would pick: the bulk skips those peers, and a flag that ignored them showed a
// Download button on a release the bulk then refused (Various - The Lords Of Svek, rank 1 offline).
const laneTotal = (db: DatabaseSync, lane: InboxLane, offlinePeers: ReadonlySet<string>): number => {
  const maxAutoRetryAttempts = loadAutoRetrySettings(db).maxAttempts;
  const countClause = (clause: { sql: string; params: (string | number)[] }): number =>
    (
      db
        .prepare(`SELECT COUNT(*) AS n FROM releases WHERE in_collection = 1 AND ${clause.sql}`)
        .get(...clause.params) as { n: number }
    ).n;
  switch (lane) {
    case "library":
    case "search_failed":
    case "download_gave_up":
    case "handling":
    case "searched_no_match":
      return countClause(inboxLaneClauses(lane, maxAutoRetryAttempts)[0]!);
    case "contested":
      return memoizedWaitingLaneSnapshot(db, offlinePeers).contested.size;
    case "below_floor":
      return memoizedWaitingLaneSnapshot(db, offlinePeers).below.size;
    case "incomplete_album":
      // Same table the page shows, not the backlog alone.
      return incompleteAlbumTableIdsMemo(db).length;
    default: {
      const _exhaustive: never = lane;
      return _exhaustive;
    }
  }
};

export const inboxCounts = (db: DatabaseSync, offlinePeers: ReadonlySet<string>): InboxCounts => {
  const maxAutoRetryAttempts = loadAutoRetrySettings(db).maxAttempts;
  const countClause = (clause: { sql: string; params: (string | number)[] }): number =>
    (
      db
        .prepare(`SELECT COUNT(*) AS n FROM releases WHERE in_collection = 1 AND ${clause.sql}`)
        .get(...clause.params) as { n: number }
    ).n;

  const library = countClause(inboxLaneClauses("library")[0]!);
  const search_failed = countClause(inboxLaneClauses("search_failed")[0]!);
  const download_gave_up = countClause(inboxLaneClauses("download_gave_up", maxAutoRetryAttempts)[0]!);
  const handling = countClause(inboxLaneClauses("handling", maxAutoRetryAttempts)[0]!);
  const searched_no_match = countClause(inboxLaneClauses("searched_no_match")[0]!);

  const snapshot = memoizedWaitingLaneSnapshot(db, offlinePeers);

  // Rail and page show one table, so the addable half is the backlog's complement in it. It used to be suppressed
  // whenever the backlog had a row, which read "1" beside a page listing a dozen shorts. One measured pass serves
  // both numbers instead of computing the table twice.
  // The table leads with the backlog, deduplicated, so the backlog's length is how many of its members are backlog rows.
  const incompleteTable = incompleteAlbumTableIdsMemo(db);
  const incomplete_album = incompleteAlbumReleaseIds(db).length;
  const incomplete_album_addable = incompleteTable.length - incomplete_album;

  return {
    library,
    contested: snapshot.contested.size,
    below_floor: snapshot.below.size,
    incomplete_album,
    incomplete_album_addable,
    search_failed,
    download_gave_up,
    handling,
    searched_no_match,
    // Backlog lanes are listed but never counted here: the badge means "needs a decision".
    needsYou:
      library + snapshot.contested.size + snapshot.below.size + incomplete_album + search_failed + download_gave_up,
  };
};

const listWaitingQualityLane = (
  db: DatabaseSync,
  listQuery: ListReleasesQuery,
  lane: "contested" | "below_floor",
  telemetry: Map<number, Telemetry>,
  movesOn: Map<number, QueuedMovesOn>,
  offlinePeers: ReadonlySet<string>,
): ListReleasesResult => {
  const snapshot = memoizedWaitingLaneSnapshot(db, offlinePeers);
  const isContestedLane = lane === "contested";
  const memberSet = isContestedLane ? snapshot.contested : snapshot.below;
  const total = memberSet.size;
  const pageIds = sortedReleaseIdsPage(db, [...memberSet], listQuery.sort, listQuery.limit, listQuery.offset);
  const emptyCounts = emptyStatusCounts();
  if (pageIds.length === 0) {
    return {
      items: [],
      total,
      missingTracklists: isContestedLane ? snapshot.missingTracklists : [],
      counts: emptyCounts,
      decadeCounts: {},
      genreCounts: {},
      styleCounts: {},
      collectionTotal: 0,
    };
  }
  const marks = pageIds.map(() => "?").join(", ");
  const filtered = { where: `WHERE in_collection = 1 AND release_id IN (${marks})`, params: pageIds };
  const pageRows = listPageRows(db, filtered, listQuery.sort, pageIds.length, 0);
  const failedIds = pageRows
    .filter((row) => row.status === RELEASE_STATUS.failed)
    .map((row) => row.release_id);
  const downloadErrors = downloadErrorsOf(db, failedIds);
  const rows: ReleaseRow[] = pageRows.map((row) => ({
    ...row,
    is_download_error: row.status === RELEASE_STATUS.failed && downloadErrors.has(row.release_id) ? 1 : 0,
  }));
  const progress = progressFor(db, pageIds, telemetry);
  const deadlines = earliestMovesOnByRelease(movesOn.values());
  const belowFloor = isContestedLane ? new Set<number>() : memberSet;
  const contested = isContestedLane ? memberSet : new Set<number>();
  const floorNotes = isContestedLane ? new Map<number, string>() : pickDetails(snapshot.belowDetails, pageIds);
  const contestNotes = isContestedLane ? pickDetails(snapshot.contestDetails, pageIds) : new Map<number, string>();
  const candidateNotes = new Map([...floorNotes, ...contestNotes]);
  const albumCoverage = albumTrackCoverageFor(db, coveredPages(rows));
  const items = rows.map((row) =>
    toItem(
      row,
      progress.get(row.release_id) ?? null,
      deadlines.get(row.release_id) ?? null,
      belowFloor,
      contested,
      candidateNotes,
      new Set(),
      albumCoverage,
    ),
  );
  return {
    items,
    total,
    missingTracklists: isContestedLane ? snapshot.missingTracklists : [],
    counts: emptyCounts,
    decadeCounts: {},
    genreCounts: {},
    styleCounts: {},
    collectionTotal: 0,
  };
};

// Still missing is one table, not a backlog plus a separate list of shorts. Backlog members come first (they are
// what the rail count means), then every other short album in the library that a source could still fill, so the
// gaps are visible in the same list. Opt-in candidates are only fetched for the lane's own pages, never for the
// collection.
const listIncompleteAlbumLane = (
  db: DatabaseSync,
  listQuery: ListReleasesQuery,
  telemetry: Map<number, Telemetry>,
  movesOn: Map<number, QueuedMovesOn>,
): ListReleasesResult => {
  const backlogSet = new Set(incompleteAlbumReleaseIds(db));
  const table = incompleteAlbumTableIdsMemo(db);
  const page = listIncompleteMembers(db, listQuery, telemetry, movesOn, table, backlogSet);
  return { ...page, incompleteBacklog: backlogSet };
};

// Short albums that could join Still missing. Same rows the lane itself renders, so the page that offers
// them looks and behaves like every other list instead of inventing a second table.
export const listIncompleteOptInCandidates = (
  db: DatabaseSync,
  listQuery: ListReleasesQuery,
  telemetry: Map<number, Telemetry> = new Map(),
  movesOn: Map<number, QueuedMovesOn> = new Map(),
): ListReleasesResult => listIncompleteMembers(db, listQuery, telemetry, movesOn, incompleteAlbumOptInCandidateIds(db, 500), null);

const listIncompleteMembers = (
  db: DatabaseSync,
  listQuery: ListReleasesQuery,
  telemetry: Map<number, Telemetry>,
  movesOn: Map<number, QueuedMovesOn>,
  memberIds: number[],
  // The backlog set. Null for the old opt-in-only read, which has no backlog rows at all.
  backlogIds: ReadonlySet<number> | null,
): ListReleasesResult => {
  const incomplete = backlogIds ?? new Set<number>();
  const total = memberIds.length;
  const pageIds = sortedReleaseIdsPage(db, memberIds, listQuery.sort, listQuery.limit, listQuery.offset);
  const emptyCounts = emptyStatusCounts();
  if (pageIds.length === 0) {
    return {
      items: [],
      total,
      missingTracklists: [],
      counts: emptyCounts,
      decadeCounts: {},
      genreCounts: {},
      styleCounts: {},
      collectionTotal: 0,
    };
  }
  const marks = pageIds.map(() => "?").join(", ");
  const filtered = { where: `WHERE in_collection = 1 AND release_id IN (${marks})`, params: pageIds };
  const pageRows = listPageRows(db, filtered, listQuery.sort, pageIds.length, 0).map((row) => ({
    ...row,
    is_download_error: 0,
  }));
  const progress = progressFor(db, pageIds, telemetry);
  const deadlines = earliestMovesOnByRelease(movesOn.values());
  const albumCoverage = albumTrackCoverageFor(db, coveredPages(pageRows));
  const backlog = backlogIds ?? new Set<number>();
  const incompleteForRow = (releaseId: number): ReadonlySet<number> =>
    backlog.has(releaseId) || backlogIds === null ? backlog : new Set([releaseId]);
  const readinessById =
    backlogIds === null ? new Map() : gapReadinessForReleaseIds(db, pageIds);
  const items = pageRows.map((row) => {
    const onBacklog = backlogIds === null ? null : backlog.has(row.release_id);
    const readiness = readinessById.get(row.release_id);
    const item: ReleaseListItem = {
      ...toItem(
        row,
        progress.get(row.release_id) ?? null,
        deadlines.get(row.release_id) ?? null,
        new Set(),
        new Set(),
        new Map(),
        incompleteForRow(row.release_id),
        albumCoverage,
      ),
      ...(onBacklog === null ? {} : { incompleteBacklog: onBacklog }),
      ...(readiness === undefined ? {} : { gapReadiness: readiness }),
    };
    if (onBacklog === false) {
      item.next = { ...item.next, headline: "Short on disc", label: "Track gaps" };
    } else if (readiness !== undefined) {
      item.next = nextForIncompleteGap(readiness, item.next);
    }
    return item;
  });
  return {
    items,
    total,
    missingTracklists: [],
    counts: emptyCounts,
    decadeCounts: {},
    genreCounts: {},
    styleCounts: {},
    collectionTotal: 0,
  };
};

const listHuntQueue = (
  db: DatabaseSync,
  listQuery: ListReleasesQuery,
  telemetry: Map<number, Telemetry>,
  movesOn: Map<number, QueuedMovesOn>,
  offlinePeers: ReadonlySet<string>,
): ListReleasesResult => {
  const { ids: memberIds, counts: huntQueueCounts } = huntQueueMembers(db, offlinePeers);
  const total = memberIds.length;
  const pageIds = sortedReleaseIdsPage(db, memberIds, listQuery.sort, listQuery.limit, listQuery.offset);
  const statusRows = db
    .prepare("SELECT status, COUNT(*) AS n FROM releases WHERE in_collection = 1 GROUP BY status")
    .all() as { status: ReleaseStatus; n: number }[];
  const counts = emptyStatusCounts();
  for (const row of statusRows) {
    counts[row.status] = row.n;
  }
  const collectionTotal = Object.values(counts).reduce((sum, n) => sum + n, 0);
  if (pageIds.length === 0) {
    return {
      items: [],
      total,
      huntQueueCounts,
      missingTracklists: [],
      counts,
      decadeCounts: {},
      genreCounts: {},
      styleCounts: {},
      collectionTotal,
    };
  }
  const marks = pageIds.map(() => "?").join(", ");
  const filtered = { where: `WHERE in_collection = 1 AND release_id IN (${marks})`, params: pageIds };
  const pageRows = listPageRows(db, filtered, listQuery.sort, pageIds.length, 0);
  const failedIds = pageRows
    .filter((row) => row.status === RELEASE_STATUS.failed)
    .map((row) => row.release_id);
  const downloadErrors = downloadErrorsOf(db, failedIds);
  const rows: ReleaseRow[] = pageRows.map((row) => ({
    ...row,
    is_download_error: row.status === RELEASE_STATUS.failed && downloadErrors.has(row.release_id) ? 1 : 0,
  }));
  const progress = progressFor(db, pageIds, telemetry);
  const deadlines = earliestMovesOnByRelease(movesOn.values());
  const pickIds = sourcePickReleaseIds(rows);
  const { below: belowFloor, details: floorNotes } = belowFloorDetail(db, pickIds, offlinePeers);
  const { contested, details: contestNotes, missingTracklists } = contestedOnly(db, pickIds);
  const candidateNotes = new Map([...floorNotes, ...contestNotes]);
  const albumCoverage = albumTrackCoverageFor(db, coveredPages(rows));
  const items = rows.map((row) =>
    toItem(
      row,
      progress.get(row.release_id) ?? null,
      deadlines.get(row.release_id) ?? null,
      belowFloor,
      contested,
      candidateNotes,
      new Set(),
      albumCoverage,
    ),
  );
  return {
    items,
    total,
    huntQueueCounts,
    missingTracklists,
    counts,
    decadeCounts: {},
    genreCounts: {},
    styleCounts: {},
    collectionTotal,
  };
};

const sourcePickReleaseIds = (rows: ReleaseRow[]): number[] =>
  rows
    .filter(
      (row) =>
        row.status === RELEASE_STATUS.candidates_found ||
        (row.status === RELEASE_STATUS.failed && row.is_download_error === 1),
    )
    .map((row) => row.release_id);

const pickDetails = (source: Map<number, string>, releaseIds: number[]): Map<number, string> => {
  const picked = new Map<number, string>();
  for (const releaseId of releaseIds) {
    const detail = source.get(releaseId);
    if (detail !== undefined) picked.set(releaseId, detail);
  }
  return picked;
};

/** Release ids on the current list page — scopes live-download Redis reads on GET /api/releases. */
export const releaseIdsForListPage = (db: DatabaseSync, query: ListReleasesQuery): number[] => {
  const huntQueue = query.huntQueue === true;
  const listQuery: ListReleasesQuery = huntQueue
    ? { ...query, statuses: [...HUNT_QUEUE_STATUSES], status: undefined, huntQueue: true }
    : query;
  if (huntQueue) {
    const { ids } = huntQueueMembers(db, new Set());
    return sortedReleaseIdsPage(db, ids, listQuery.sort, listQuery.limit, listQuery.offset);
  }
  if (listQuery.lane === "incomplete_album") {
    return sortedReleaseIdsPage(db, incompleteAlbumTableIdsMemo(db), listQuery.sort, listQuery.limit, listQuery.offset);
  }
  if (listQuery.lane === "contested" || listQuery.lane === "below_floor") {
    const snapshot = memoizedWaitingLaneSnapshot(db, new Set());
    const memberSet = listQuery.lane === "contested" ? snapshot.contested : snapshot.below;
    return sortedReleaseIdsPage(db, [...memberSet], listQuery.sort, listQuery.limit, listQuery.offset);
  }
  const maxAutoRetryAttempts = loadAutoRetrySettings(db).maxAttempts;
  const laneClauses =
    listQuery.lane === undefined ? [] : inboxLaneClauses(listQuery.lane, maxAutoRetryAttempts);
  const baseClauses =
    listQuery.lane === undefined
      ? [IN_COLLECTION, ...baseClausesOf(listQuery)]
      : [IN_COLLECTION, ...laneClauses, ...searchClause(listQuery.q), ...letterClause(listQuery.letter)];
  const filtered =
    listQuery.lane === undefined
      ? selectionWhere(listQuery)
      : whereOf([
          ...baseClauses,
          ...decadeClause(listQuery.decades),
          ...tagClause("genres", listQuery.genres),
          ...tagClause("styles", listQuery.styles),
        ]);
  const rows = db
    .prepare(
      `SELECT release_id FROM releases ${filtered.where} ORDER BY ${orderByOf(listQuery.sort)} LIMIT ? OFFSET ?`,
    )
    .all(...filtered.params, listQuery.limit, listQuery.offset) as { release_id: number }[];
  return rows.map((row) => row.release_id);
};

const listShortAlbums = (
  db: DatabaseSync,
  listQuery: ListReleasesQuery,
  telemetry: Map<number, Telemetry>,
  movesOn: Map<number, QueuedMovesOn>,
): ListReleasesResult => {
  // Membership comes from coverage, so the other filters still narrow it rather than replacing it.
  const shortIds = shortAlbumReleaseIds(db);
  const shortSet = new Set(shortIds);
  const scoped =
    listQuery.lane === undefined ? selectionWhere(listQuery) : whereOf([IN_COLLECTION, ...baseClausesOf(listQuery)]);
  const matchingIds = (
    db
      .prepare(`SELECT release_id FROM releases ${scoped.where} ORDER BY ${orderByOf(listQuery.sort)}`)
      .all(...scoped.params) as { release_id: number }[]
  )
    .map((row) => row.release_id)
    .filter((releaseId) => shortSet.has(releaseId));
  const total = matchingIds.length;
  const pageIds = matchingIds.slice(listQuery.offset, listQuery.offset + listQuery.limit);

  const counts = emptyStatusCounts();
  for (const row of db
    .prepare("SELECT status, COUNT(*) AS n FROM releases WHERE in_collection = 1 GROUP BY status")
    .all() as { status: ReleaseStatus; n: number }[]) {
    counts[row.status] = row.n;
  }
  const collectionTotal = Object.values(counts).reduce((sum, n) => sum + n, 0);

  if (pageIds.length === 0) {
    return {
      items: [],
      total,
      shortAlbumCount: shortSet.size,
      missingTracklists: [],
      counts,
      decadeCounts: {},
      genreCounts: {},
      styleCounts: {},
      collectionTotal,
    };
  }

  const marks = pageIds.map(() => "?").join(", ");
  const filtered = { where: `WHERE in_collection = 1 AND release_id IN (${marks})`, params: pageIds };
  const rows: ReleaseRow[] = listPageRows(db, filtered, listQuery.sort, pageIds.length, 0).map((row) => ({
    ...row,
    is_download_error: 0,
  }));
  const progress = progressFor(db, pageIds, telemetry);
  const deadlines = earliestMovesOnByRelease(movesOn.values());
  const albumCoverage = albumTrackCoverageFor(db, pageIds);
  const items = rows.map((row) =>
    toItem(
      row,
      progress.get(row.release_id) ?? null,
      deadlines.get(row.release_id) ?? null,
      new Set(),
      new Set(),
      new Map(),
      new Set(),
      albumCoverage,
    ),
  );
  return {
    items,
    total,
    shortAlbumCount: shortSet.size,
    missingTracklists: [],
    counts,
    decadeCounts: {},
    genreCounts: {},
    styleCounts: {},
    collectionTotal,
  };
};

export const listReleases = (
  db: DatabaseSync,
  query: ListReleasesQuery,
  telemetry: Map<number, Telemetry>,
  movesOn: Map<number, QueuedMovesOn> = new Map(),
  offlinePeers: ReadonlySet<string> = new Set(),
): ListReleasesResult => {
  const huntQueue = query.huntQueue === true;
  const listQuery: ListReleasesQuery = huntQueue
    ? { ...query, statuses: [...HUNT_QUEUE_STATUSES], status: undefined, huntQueue: true }
    : query;
  if (listQuery.shortAlbumsOnly === true) {
    return listShortAlbums(db, listQuery, telemetry, movesOn);
  }
  if (listQuery.lane === "incomplete_album") {
    return listIncompleteAlbumLane(db, listQuery, telemetry, movesOn);
  }
  if (listQuery.lane === "contested" || listQuery.lane === "below_floor") {
    return listWaitingQualityLane(db, listQuery, listQuery.lane, telemetry, movesOn, offlinePeers);
  }
  if (huntQueue) {
    return listHuntQueue(db, listQuery, telemetry, movesOn, offlinePeers);
  }
  const maxAutoRetryAttempts = loadAutoRetrySettings(db).maxAttempts;
  const laneClauses =
    listQuery.lane === undefined ? [] : inboxLaneClauses(listQuery.lane, maxAutoRetryAttempts);
  // The lane views are collection-only by definition (they exist to triage records the user owns), so the wantlist
  // scope never reaches them: only the plain library list carries a scope.
  const scope = listQuery.lane === undefined ? scopeClause(listQuery.wantlist, "replace") : IN_COLLECTION;
  const baseClauses =
    listQuery.lane === undefined
      ? [scope, ...baseClausesOf(listQuery)]
      : [IN_COLLECTION, ...laneClauses, ...searchClause(listQuery.q), ...letterClause(listQuery.letter)];
  const base = whereOf(baseClauses);
  // The genre counts ignore their own filter, like the decade counts ignore theirs.
  const withoutGenres = whereOf([...baseClauses, ...decadeClause(listQuery.decades)]);
  // The list is not a selection filter: its scope was decided above, so the where clause is built from baseClauses
  // directly. selectionWhere widens for filters (Auto Hunt, bulk search), which is the opposite of what the
  // library's Wantlist switch shows.
  const filtered =
    listQuery.lane === undefined
      ? whereOf([
          scope,
          ...baseClausesOf(listQuery),
          ...decadeClause(listQuery.decades),
          ...tagClause("genres", listQuery.genres),
          ...tagClause("styles", listQuery.styles),
        ])
      : whereOf([
          ...baseClauses,
          ...decadeClause(listQuery.decades),
          ...tagClause("genres", listQuery.genres),
          ...tagClause("styles", listQuery.styles),
        ]);

  const total = listQuery.lane === undefined
    ? (db.prepare(`SELECT COUNT(*) AS n FROM releases ${filtered.where}`).get(...filtered.params) as { n: number }).n
    : laneTotal(db, listQuery.lane, offlinePeers);

  const pageRows = listPageRows(db, filtered, listQuery.sort, listQuery.limit, listQuery.offset);
  const failedIds = pageRows
    .filter((row) => row.status === RELEASE_STATUS.failed)
    .map((row) => row.release_id);
  const downloadErrors = downloadErrorsOf(db, failedIds);
  const rows: ReleaseRow[] = pageRows.map((row) => ({
    ...row,
    is_download_error: row.status === RELEASE_STATUS.failed && downloadErrors.has(row.release_id) ? 1 : 0,
  }));
  const progress = progressFor(db, rows.map((row) => row.release_id), telemetry);
  const deadlines = earliestMovesOnByRelease(movesOn.values());
  const pickIds = sourcePickReleaseIds(rows);
  const { below: belowFloor, details: floorNotes } = belowFloorDetail(db, pickIds, offlinePeers);
  const { contested, details: contestNotes, missingTracklists } = contestedOnly(db, pickIds);
  // Contested is the stronger claim, so its note wins where a release is both.
  const candidateNotes = new Map([...floorNotes, ...contestNotes]);

  const counts = emptyStatusCounts();
  const statusRows = db
    .prepare("SELECT status, COUNT(*) AS n FROM releases WHERE in_collection = 1 GROUP BY status")
    .all() as { status: ReleaseStatus; n: number }[];
  for (const row of statusRows) {
    counts[row.status] = row.n;
  }

  const includeFacets = listQuery.includeFacets !== false;
  const decadeCounts: Record<string, number> = {};
  let genreCounts: Record<string, number> = {};
  let styleCounts: Record<string, number> = {};
  if (includeFacets) {
    const decadeRows = db
      .prepare(
        `SELECT ${DECADE_BUCKET_SQL} AS decade, COUNT(*) AS n
         FROM releases ${base.where}
         GROUP BY decade`,
      )
      .all(...base.params) as { decade: string; n: number }[];
    for (const row of decadeRows) {
      decadeCounts[row.decade] = row.n;
    }
    genreCounts = facetCounts(db, "genres", withoutGenres);
    const stylesWhere = whereOf([
      ...baseClauses,
      ...decadeClause(listQuery.decades),
      ...tagClause("genres", listQuery.genres),
    ]);
    styleCounts = facetCounts(db, "styles", stylesWhere);
  }

  const albumCoverage = albumTrackCoverageFor(db, coveredPages(rows));
  const items = rows.map((row) =>
    toItem(
      row,
      progress.get(row.release_id) ?? null,
      deadlines.get(row.release_id) ?? null,
      belowFloor,
      contested,
      candidateNotes,
      new Set(),
      albumCoverage,
    ),
  );

  return {
    items,
    total,
    // Contested rows need a tracklist to settle the contest; short downloaded rows need one to name the album's
    // length. One background fetch serves both.
    missingTracklists: [...new Set([...missingTracklists, ...needTracklist(db, rows)])],
    counts,
    // The tab's count changes only when an album is filed, and this costs a full coverage pass over the library
    // (~40 ms at 2,000 albums, against ~24 ms for the rest of the read). A list read fires per keystroke, so the
    // count is computed when the browser asks for it rather than on every filter the user types.
    ...(listQuery.includeShortCount === true ? { shortAlbumCount: shortAlbumCount(db) } : {}),
    decadeCounts,
    genreCounts,
    styleCounts,
    collectionTotal: Object.values(counts).reduce((sum, n) => sum + n, 0),
    wantlistTotal: countWantlist(db),
  };
};

export type FacetSummaryResult = Pick<
  ListReleasesResult,
  "total" | "collectionTotal" | "decadeCounts" | "genreCounts" | "styleCounts"
> & { wantlistTotal: number };

/** Facet counts and scope total without Redis, telemetry, or row hydration — for auto-hunt scope UI. */
export const listFacetSummary = (db: DatabaseSync, query: ListReleasesQuery): FacetSummaryResult => {
  if (query.lane !== undefined || query.huntQueue === true) {
    throw new Error("facet summary does not support inbox lanes or hunt queue");
  }
  const baseClauses = [scopeClause(query.wantlist, "replace"), ...baseClausesOf(query)];
  const base = whereOf(baseClauses);
  const withoutGenres = whereOf([...baseClauses, ...decadeClause(query.decades)]);
  // Built from baseClauses, like the list: the facet summary describes the scope it is asked about (the library's),
  // while selectionWhere widens for filters.
  const filtered = whereOf([
    ...baseClauses,
    ...decadeClause(query.decades),
    ...tagClause("genres", query.genres),
    ...tagClause("styles", query.styles),
  ]);

  const total = (db.prepare(`SELECT COUNT(*) AS n FROM releases ${filtered.where}`).get(...filtered.params) as { n: number }).n;
  const collectionTotal = (db.prepare(`SELECT COUNT(*) AS n FROM releases WHERE in_collection = 1`).get() as { n: number }).n;

  const decadeCounts: Record<string, number> = {};
  const decadeRows = db
    .prepare(
      `SELECT ${DECADE_BUCKET_SQL} AS decade, COUNT(*) AS n
       FROM releases ${base.where}
       GROUP BY decade`,
    )
    .all(...base.params) as { decade: string; n: number }[];
  for (const row of decadeRows) {
    decadeCounts[row.decade] = row.n;
  }
  const genreCounts = facetCounts(db, "genres", withoutGenres);
  const stylesWhere = whereOf([...baseClauses, ...decadeClause(query.decades), ...tagClause("genres", query.genres)]);
  const styleCounts = facetCounts(db, "styles", stylesWhere);

  return { total, collectionTotal, wantlistTotal: countWantlist(db), decadeCounts, genreCounts, styleCounts };
};
