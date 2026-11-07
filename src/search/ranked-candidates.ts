import type { DatabaseSync } from "node:sqlite";

import { isDemoted, recentQueueExpiries } from "../downloads/peer-memory.ts";
import { loadMatchSettings } from "../settings/match-settings.ts";
import type { QualityTier } from "./audio.ts";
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

// Candidates of one search, best first. The review panel and "download best" both read this order, so rank 1 is the same everywhere.
// The quality preference from Settings decides the tier order. A peer whose queued files recently expired sorts after the others.
export const rankedCandidateRows = (db: DatabaseSync, releaseId: number, searchId: number): CandidateRow[] => {
  const expiries = recentQueueExpiries(db, new Date());
  const { tierOrder } = loadMatchSettings(db);
  return (
    db
      .prepare(
        `SELECT id, peer_username, directory, file_count, total_bytes, quality_tier, upload_speed,
                free_upload_slots, queue_length, score, match_strength, is_chosen,
                check_verdict, check_checked_files, check_suspect_files
         FROM candidates WHERE release_id = ? AND search_id = ?`,
      )
      .all(releaseId, searchId) as CandidateRow[]
  ).sort(
    (a, b) =>
      Number(isDemoted(expiries, a.peer_username)) - Number(isDemoted(expiries, b.peer_username)) ||
      compareRankable(rankableOf(a), rankableOf(b), tierOrder),
  );
};

// The same order for many releases at once, from one query. The list view needs each release's best candidate to
// say whether its candidates disagree, and doing that per row would be one query per release on every page.
export const rankedRowsByRelease = (db: DatabaseSync, releaseIds: readonly number[]): Map<number, CandidateRow[]> => {
  const byRelease = new Map<number, CandidateRow[]>();
  if (releaseIds.length === 0) return byRelease;

  const expiries = recentQueueExpiries(db, new Date());
  const { tierOrder } = loadMatchSettings(db);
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
  for (const [releaseId, list] of byRelease) {
    byRelease.set(
      releaseId,
      list.sort(
        (a, b) =>
          Number(isDemoted(expiries, a.peer_username)) - Number(isDemoted(expiries, b.peer_username)) ||
          compareRankable(rankableOf(a), rankableOf(b), tierOrder),
      ),
    );
  }
  return byRelease;
};
