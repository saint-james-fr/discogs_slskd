import type { DatabaseSync } from "node:sqlite";

import { registerCachedReadInvalidator } from "../live/events.ts";
import { RELEASE_STATUS } from "../db/schema.ts";
import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { coverTracklist } from "../discogs/tracklist.ts";
import {
  libraryCoversTracklist,
  releasesWithFillableGap,
  shortAlbumReleaseIds,
} from "../library/album-coverage.ts";

// Downloaded releases the user started as a partial mix and have not finished or dismissed.
export const incompleteAlbumReleaseIds = (db: DatabaseSync): number[] => {
  const rows = db
    .prepare(
      `SELECT release_id FROM releases
       WHERE in_collection = 1
         AND status = ?
         AND partial_mix_at IS NOT NULL
         AND incomplete_album_dismissed_at IS NULL
         AND tracklist IS NOT NULL
       ORDER BY release_id`,
    )
    .all(RELEASE_STATUS.downloaded) as { release_id: number }[];

  return rows
    .filter((row) => !libraryCoversTracklist(db, row.release_id))
    .map((row) => row.release_id);
};

// Downloaded shorts the user can add to Still missing: wanted gap, no active lane, not dismissed.
// The release must have a library folder: a "0 of 2 tracks" row is a download that never got there (out of
// retries, or filed without its files), which belongs to Needs you / Handling, not to an incomplete tracklist.
export const incompleteAlbumOptInCandidateIds = (db: DatabaseSync, limit = 50): number[] => {
  const lane = new Set(incompleteAlbumReleaseIds(db));
  const shorts = shortAlbumReleaseIds(db).filter((releaseId) => !lane.has(releaseId));
  if (shorts.length === 0) return [];
  const fillable = releasesWithFillableGap(db, shorts);
  const marks = shorts.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT release_id, incomplete_album_dismissed_at, partial_mix_at, library_path
       FROM releases WHERE release_id IN (${marks})`,
    )
    .all(...shorts) as {
    release_id: number;
    incomplete_album_dismissed_at: string | null;
    partial_mix_at: string | null;
    library_path: string | null;
  }[];
  const eligible = rows
    .filter(
      (row) =>
        row.library_path !== null &&
        row.partial_mix_at === null &&
        row.incomplete_album_dismissed_at === null &&
        fillable.has(row.release_id) &&
        !libraryCoversTracklist(db, row.release_id),
    )
    .map((row) => row.release_id);
  return eligible.slice(0, limit);
};

// Still missing is one table: the backlog first, then every other short album a source could still fill. Shared
// with releaseIdsForListPage so a bulk action on the lane reaches exactly the rows the page showed.
export const incompleteAlbumTableIds = (db: DatabaseSync): number[] => {
  const backlog = incompleteAlbumReleaseIds(db);
  const seen = new Set(backlog);
  return [...backlog, ...incompleteAlbumOptInCandidateIds(db, Number.MAX_SAFE_INTEGER).filter((id) => !seen.has(id))];
};

// The table above measures every downloaded album against its tracklist (~35 ms here, and the rail count calls it
// twice per inbox count). It only moves on a write to a release or one of its files, and those call
// invalidateIncompleteAlbumTable, so one pass per change serves every tab and every lane read.
// Keyed by store, not just held: tests open a fresh in-memory database per case, and a value from the previous one
// would answer for the wrong rows.
let tableMemo: { db: DatabaseSync; ids: number[] } | null = null;

const invalidateIncompleteAlbumTable = (): void => {
  tableMemo = null;
};

registerCachedReadInvalidator(invalidateIncompleteAlbumTable);

export const incompleteAlbumTableIdsMemo = (db: DatabaseSync): number[] => {
  if (tableMemo === null || tableMemo.db !== db) tableMemo = { db, ids: incompleteAlbumTableIds(db) };
  return tableMemo.ids;
};

const uncoveredPositionsOf = (db: DatabaseSync, releaseId: number): string[] => {
  const row = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { tracklist: string | null }
    | undefined;
  const tracklist = readStoredTracklist(row?.tracklist ?? null);
  if (tracklist === null || tracklist.length === 0) return [];
  const paths = (
    db.prepare("SELECT path FROM library_files WHERE release_id = ? ORDER BY path").all(releaseId) as { path: string }[]
  ).map((entry) => entry.path);
  return coverTracklist(
    tracklist,
    paths.map((path) => ({ remoteFilename: path })),
  )
    .filter((track) => !track.covered)
    .map((track) => track.position);
};

export const optInIncompleteAlbum = (db: DatabaseSync, releaseId: number): void => {
  const row = db
    .prepare(
      `SELECT status, tracklist, partial_mix_at, incomplete_album_dismissed_at
       FROM releases WHERE release_id = ?`,
    )
    .get(releaseId) as
    | {
        status: string;
        tracklist: string | null;
        partial_mix_at: string | null;
        incomplete_album_dismissed_at: string | null;
      }
    | undefined;
  if (row === undefined || row.status !== RELEASE_STATUS.downloaded) {
    throw new Error("Release is not in your library.");
  }
  if (row.partial_mix_at !== null && row.incomplete_album_dismissed_at === null) {
    throw new Error("Release is already tracking missing tracks.");
  }
  const uncovered = uncoveredPositionsOf(db, releaseId);
  if (uncovered.length === 0) {
    throw new Error("No missing tracks to track.");
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE releases SET partial_mix_at = ?, incomplete_album_dismissed_at = NULL,
     partial_mix_wanted_positions = ?, updated_at = ? WHERE release_id = ?`,
  ).run(now, JSON.stringify(uncovered), now, releaseId);
};

export const syncIncompleteAlbumLane = (db: DatabaseSync, releaseId: number): void => {
  const row = db
    .prepare(
      "SELECT partial_mix_at, incomplete_album_dismissed_at FROM releases WHERE release_id = ?",
    )
    .get(releaseId) as { partial_mix_at: string | null; incomplete_album_dismissed_at: string | null } | undefined;
  if (row === undefined || row.partial_mix_at === null || row.incomplete_album_dismissed_at !== null) return;
  if (libraryCoversTracklist(db, releaseId)) {
    db.prepare(
      "UPDATE releases SET partial_mix_at = NULL, partial_mix_wanted_positions = NULL, updated_at = ? WHERE release_id = ?",
    ).run(
      new Date().toISOString(),
      releaseId,
    );
  }
};
