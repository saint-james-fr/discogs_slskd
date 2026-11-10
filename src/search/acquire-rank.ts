import type { DatabaseSync } from "node:sqlite";

import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { coverTracklist, type TracklistEntry } from "../discogs/tracklist.ts";
import { isBelowFloor, type QualityTier } from "./audio.ts";
import { compareRankable, type RankableCandidate } from "./match.ts";
import type { CandidateRow } from "./ranked-candidates.ts";
import { toCheckVerdict } from "./transcode-check.ts";

export const trackCoverageCount = (
  tracklist: readonly TracklistEntry[] | null,
  filenames: readonly string[],
): number | null => {
  if (tracklist === null || tracklist.length === 0) return null;
  return coverTracklist(
    tracklist,
    filenames.map((remoteFilename) => ({ remoteFilename })),
  ).filter((track) => track.covered).length;
};

const rankableOf = (row: CandidateRow): RankableCandidate => ({
  tier: row.quality_tier as QualityTier,
  check: toCheckVerdict(row.check_verdict),
  score: row.score,
  fileCount: row.file_count,
  uploadSpeed: row.upload_speed ?? 0,
  hasFreeUploadSlot: row.free_upload_slots === 1,
  queueLength: row.queue_length ?? 0,
});

type AcquireSortable = {
  row: CandidateRow;
  rankable: RankableCandidate;
  coverage: number | null;
  belowFloor: boolean;
};

// Acquisition order: below floor last → track coverage (when known) → tier rank. Demotion is applied before this.
export const compareAcquireSortable = (
  a: AcquireSortable,
  b: AcquireSortable,
  tierOrder: readonly QualityTier[],
): number => {
  const floor = Number(a.belowFloor) - Number(b.belowFloor);
  if (floor !== 0) return floor;
  if (a.coverage !== null && b.coverage !== null && a.coverage !== b.coverage) {
    return b.coverage - a.coverage;
  }
  return compareRankable(a.rankable, b.rankable, tierOrder);
};

export const sortCandidatesForAcquire = (
  rows: readonly CandidateRow[],
  tracklist: readonly TracklistEntry[] | null,
  filenamesByCandidateId: ReadonlyMap<number, readonly string[]>,
  tierOrder: readonly QualityTier[],
  floorTier: QualityTier | null,
): CandidateRow[] => {
  const sortables: AcquireSortable[] = rows.map((row) => ({
    row,
    rankable: rankableOf(row),
    coverage: trackCoverageCount(tracklist, filenamesByCandidateId.get(row.id) ?? []),
    belowFloor: isBelowFloor(tierOrder, row.quality_tier as QualityTier, floorTier),
  }));
  return sortables
    .sort((a, b) => compareAcquireSortable(a, b, tierOrder))
    .map((entry) => entry.row);
};

const filenamesForSearch = (db: DatabaseSync, releaseId: number, searchId: number): Map<number, string[]> => {
  const fileRows = db
    .prepare(
      `SELECT cf.candidate_id, cf.remote_filename
       FROM candidate_files cf
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE c.release_id = ? AND c.search_id = ?
       ORDER BY cf.id`,
    )
    .all(releaseId, searchId) as { candidate_id: number; remote_filename: string }[];
  const byCandidate = new Map<number, string[]>();
  for (const row of fileRows) {
    const files = byCandidate.get(row.candidate_id) ?? [];
    files.push(row.remote_filename);
    byCandidate.set(row.candidate_id, files);
  }
  return byCandidate;
};

export const filenamesByCandidateForReleases = (
  db: DatabaseSync,
  releaseIds: readonly number[],
): Map<number, Map<number, string[]>> => {
  const byRelease = new Map<number, Map<number, string[]>>();
  if (releaseIds.length === 0) return byRelease;
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT c.release_id, c.id AS candidate_id, cf.remote_filename
       FROM candidate_files cf
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE c.release_id IN (${marks})
         AND c.search_id = (
           SELECT s.id FROM searches s
           WHERE s.release_id = c.release_id AND s.state = 'completed'
           ORDER BY s.id DESC LIMIT 1
         )
       ORDER BY cf.id`,
    )
    .all(...releaseIds) as { release_id: number; candidate_id: number; remote_filename: string }[];
  for (const row of rows) {
    const perRelease = byRelease.get(row.release_id) ?? new Map<number, string[]>();
    const files = perRelease.get(row.candidate_id) ?? [];
    files.push(row.remote_filename);
    perRelease.set(row.candidate_id, files);
    byRelease.set(row.release_id, perRelease);
  }
  return byRelease;
};

export const tracklistsOf = (db: DatabaseSync, releaseIds: readonly number[]): Map<number, TracklistEntry[] | null> => {
  const result = new Map<number, TracklistEntry[] | null>();
  if (releaseIds.length === 0) return result;
  const marks = releaseIds.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT release_id, tracklist FROM releases WHERE release_id IN (${marks})`)
    .all(...releaseIds) as { release_id: number; tracklist: string | null }[];
  for (const row of rows) {
    result.set(row.release_id, readStoredTracklist(row.tracklist));
  }
  return result;
};

export const acquireFilenamesOf = (db: DatabaseSync, releaseId: number, searchId: number): Map<number, string[]> =>
  filenamesForSearch(db, releaseId, searchId);
