import type { DatabaseSync } from "node:sqlite";

import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { coverTracklist } from "../discogs/tracklist.ts";

export type AlbumTrackCoverage = {
  covered: number;
  total: number;
};

// How many Discogs tracklist entries match files already in the library folder for this release.
const wantedPositionsOf = (db: DatabaseSync, releaseId: number): string[] | null => {
  const row = db.prepare("SELECT partial_mix_wanted_positions FROM releases WHERE release_id = ?").get(releaseId) as
    | { partial_mix_wanted_positions: string | null }
    | undefined;
  if (row?.partial_mix_wanted_positions === null || row?.partial_mix_wanted_positions === undefined) return null;
  try {
    const parsed = JSON.parse(row.partial_mix_wanted_positions) as unknown;
    if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) return null;
    return parsed;
  } catch {
    return null;
  }
};

export const albumTrackCoverage = (db: DatabaseSync, releaseId: number): AlbumTrackCoverage | null => {
  const row = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { tracklist: string | null }
    | undefined;
  if (row === undefined) return null;
  const fullTracklist = readStoredTracklist(row.tracklist);
  if (fullTracklist === null || fullTracklist.length === 0) return null;

  const wantedPositions = wantedPositionsOf(db, releaseId);
  const tracklist =
    wantedPositions === null
      ? fullTracklist
      : fullTracklist.filter((entry) => wantedPositions.includes(entry.position));
  if (tracklist.length === 0) return null;

  const paths = (
    db.prepare("SELECT path FROM library_files WHERE release_id = ? ORDER BY path").all(releaseId) as { path: string }[]
  ).map((entry) => entry.path);

  const covered = coverTracklist(
    tracklist,
    paths.map((path) => ({ remoteFilename: path })),
  );
  return { covered: covered.filter((track) => track.covered).length, total: tracklist.length };
};

export const libraryCoversTracklist = (db: DatabaseSync, releaseId: number): boolean => {
  const coverage = albumTrackCoverage(db, releaseId);
  return coverage !== null && coverage.covered >= coverage.total;
};
