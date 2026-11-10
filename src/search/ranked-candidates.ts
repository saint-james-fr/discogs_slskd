import type { DatabaseSync } from "node:sqlite";

import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { isDemoted, recentQueueExpiries } from "../downloads/peer-memory.ts";
import { loadMatchSettings } from "../settings/match-settings.ts";
import type { QualityTier } from "./audio.ts";
import {
  acquireFilenamesOf,
  compareAcquireSortable,
  filenamesByCandidateForReleases,
  trackCoverageCount,
  tracklistsOf,
} from "./acquire-rank.ts";
import { isBelowFloor } from "./audio.ts";
import { compareRankable } from "./match.ts";
import { toCheckVerdict } from "./transcode-check.ts";

export type CandidateRow = {
  id: number;
  peer_username: string;
  directory: string;
  file_count: number;
  total_bytes: number;
  quality_tier: string;
  upload_speed: number | null;
  free_upload_slots: number | null;
  queue_length: number | null;
  score: number;
  match_strength: string;
  is_chosen: number;
  check_verdict: string | null;
  check_checked_files: number | null;
  check_suspect_files: number | null;
};

const rankableOf = (row: CandidateRow) => ({
  tier: row.quality_tier as QualityTier,
  check: toCheckVerdict(row.check_verdict),
  score: row.score,
  fileCount: row.file_count,
  uploadSpeed: row.upload_speed ?? 0,
  hasFreeUploadSlot: row.free_upload_slots === 1,
  queueLength: row.queue_length ?? 0,
});

const sortRows = (
  rows: CandidateRow[],
  expiries: Map<string, number>,
  tierOrder: readonly QualityTier[],
  floorTier: QualityTier | null,
  tracklist: ReturnType<typeof readStoredTracklist>,
  filenamesByCandidateId: ReadonlyMap<number, readonly string[]>,
): CandidateRow[] => {
  const demoted = (row: CandidateRow) => isDemoted(expiries, row.peer_username);
  if (tracklist !== null && tracklist.length > 0) {
    return [...rows]
      .map((row) => ({
        row,
        rankable: rankableOf(row),
        coverage: trackCoverageCount(tracklist, filenamesByCandidateId.get(row.id) ?? []),
        belowFloor: isBelowFloor(tierOrder, row.quality_tier as QualityTier, floorTier),
      }))
      .sort((a, b) => {
        const d = Number(demoted(a.row)) - Number(demoted(b.row));
        if (d !== 0) return d;
        return compareAcquireSortable(a, b, tierOrder);
      })
      .map((entry) => entry.row);
  }
  return [...rows].sort(
    (a, b) =>
      Number(demoted(a)) - Number(demoted(b)) ||
      compareRankable(rankableOf(a), rankableOf(b), tierOrder),
  );
};

// Candidates of one search, best first. The review panel and "download best" both read this order, so rank 1 is the same everywhere.
// The quality preference from Settings decides the tier order. A peer whose queued files recently expired sorts after the others.
export const rankedCandidateRows = (db: DatabaseSync, releaseId: number, searchId: number): CandidateRow[] => {
  const expiries = recentQueueExpiries(db, new Date());
  const { tierOrder, floorTier } = loadMatchSettings(db);
  const rows = db
    .prepare(
      `SELECT id, peer_username, directory, file_count, total_bytes, quality_tier, upload_speed,
              free_upload_slots, queue_length, score, match_strength, is_chosen,
              check_verdict, check_checked_files, check_suspect_files
       FROM candidates WHERE release_id = ? AND search_id = ?`,
    )
    .all(releaseId, searchId) as CandidateRow[];
  const tracklistRow = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { tracklist: string | null }
    | undefined;
  const tracklist = readStoredTracklist(tracklistRow?.tracklist ?? null);
  const filenamesByCandidateId = acquireFilenamesOf(db, releaseId, searchId);
  return sortRows(rows, expiries, tierOrder, floorTier, tracklist, filenamesByCandidateId);
};

// The same order for many releases at once, from one query. The list view needs each release's best candidate to
// say whether its candidates disagree, and doing that per row would be one query per release on every page.
export const rankedRowsByRelease = (db: DatabaseSync, releaseIds: readonly number[]): Map<number, CandidateRow[]> => {
  const byRelease = new Map<number, CandidateRow[]>();
  if (releaseIds.length === 0) return byRelease;

  const expiries = recentQueueExpiries(db, new Date());
  const { tierOrder, floorTier } = loadMatchSettings(db);
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT c.id, c.release_id, c.peer_username, c.directory, c.file_count, c.total_bytes, c.quality_tier,
              c.upload_speed, c.free_upload_slots, c.queue_length, c.score, c.match_strength, c.is_chosen,
              c.check_verdict, c.check_checked_files, c.check_suspect_files
       FROM candidates c
       WHERE c.release_id IN (${marks})
         AND c.search_id = (
           SELECT s.id FROM searches s
           WHERE s.release_id = c.release_id AND s.state = 'completed'
           ORDER BY s.id DESC LIMIT 1
         )`,
    )
    .all(...releaseIds) as (CandidateRow & { release_id: number })[];

  for (const row of rows) {
    const list = byRelease.get(row.release_id) ?? [];
    list.push(row);
    byRelease.set(row.release_id, list);
  }

  const tracklists = tracklistsOf(db, releaseIds);
  const filenames = filenamesByCandidateForReleases(db, releaseIds);

  for (const [releaseId, list] of byRelease) {
    byRelease.set(
      releaseId,
      sortRows(
        list,
        expiries,
        tierOrder,
        floorTier,
        tracklists.get(releaseId) ?? null,
        filenames.get(releaseId) ?? new Map(),
      ),
    );
  }
  return byRelease;
};
