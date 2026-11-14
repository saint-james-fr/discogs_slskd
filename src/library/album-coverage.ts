import type { DatabaseSync } from "node:sqlite";

import { filenamesByCandidateForReleases } from "../search/acquire-rank.ts";
import { RELEASE_STATUS } from "../db/schema.ts";
import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { coverTracklist, type TracklistEntry } from "../discogs/tracklist.ts";

// Two questions, two denominators, one pass over the files.
// The row asks "how much of this album do I have" and must use the full tracklist: a cherry-picked 2 of 3
// is short of the album, not a complete 2 of 2. The lane asks "how much of what you asked for did you get"
// and must use the wanted positions, or it would nag forever about tracks the user deliberately skipped.
export type AlbumTrackCoverage = {
  covered: number;
  total: number;
  wantedCovered: number;
  wantedTotal: number;
};

// How many Discogs tracklist entries match files already in the library folder for this release.
// The stored JSON of wanted positions, or null when the release is a whole-album download.
const parseWantedPositions = (value: string | null): string[] | null => {
  if (value === null) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) return null;
    return parsed;
  } catch {
    return null;
  }
};

const wantedPositionsOf = (db: DatabaseSync, releaseId: number): string[] | null => {
  const row = db.prepare("SELECT partial_mix_wanted_positions FROM releases WHERE release_id = ?").get(releaseId) as
    | { partial_mix_wanted_positions: string | null }
    | undefined;
  return parseWantedPositions(row?.partial_mix_wanted_positions ?? null);
};

// The shared core: one pass over the album and the library paths yields both denominators.
const coverageOf = (
  fullTracklist: readonly TracklistEntry[],
  wantedPositions: string[] | null,
  paths: readonly string[],
): AlbumTrackCoverage | null => {
  const coveredOf = (tracklist: readonly TracklistEntry[]): number => {
    if (tracklist.length === 0) return 0;
    return coverTracklist(
      tracklist,
      paths.map((path) => ({ remoteFilename: path })),
    ).filter((track) => track.covered).length;
  };

  const total = fullTracklist.length;
  if (total === 0) return null;
  const covered = coveredOf(fullTracklist);

  // A whole-album download wants everything, so the two denominators agree and the lane keeps its old meaning.
  if (wantedPositions === null) return { covered, total, wantedCovered: covered, wantedTotal: total };

  const wanted = fullTracklist.filter((entry) => wantedPositions.includes(entry.position));
  if (wanted.length === 0) return { covered, total, wantedCovered: covered, wantedTotal: total };
  return { covered, total, wantedCovered: coveredOf(wanted), wantedTotal: wanted.length };
};

export const albumTrackCoverage = (db: DatabaseSync, releaseId: number): AlbumTrackCoverage | null => {
  const row = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { tracklist: string | null }
    | undefined;
  if (row === undefined) return null;
  const fullTracklist = readStoredTracklist(row.tracklist);
  if (fullTracklist === null || fullTracklist.length === 0) return null;

  const paths = (
    db.prepare("SELECT path FROM library_files WHERE release_id = ? ORDER BY path").all(releaseId) as { path: string }[]
  ).map((entry) => entry.path);

  return coverageOf(fullTracklist, wantedPositionsOf(db, releaseId), paths);
};

// The lane's predicate: has the user got everything they asked for, whether or not that is the whole album.
export const libraryCoversTracklist = (db: DatabaseSync, releaseId: number): boolean => {
  const coverage = albumTrackCoverage(db, releaseId);
  return coverage !== null && coverage.wantedCovered >= coverage.wantedTotal;
};

// Coverage for a whole page in three queries, not three per row: the list route serves up to 500 releases, and
// albumTrackCoverage asks the database three times apiece. Same matching rule, same wanted-positions subset.
// Null when the album's length is unknown (no tracklist stored yet), which is not the same as zero covered.
export const albumTrackCoverageFor = (db: DatabaseSync, releaseIds: readonly number[]): Map<number, AlbumTrackCoverage> => {
  const coverage = new Map<number, AlbumTrackCoverage>();
  if (releaseIds.length === 0) return coverage;
  const marks = releaseIds.map(() => "?").join(", ");

  const rows = db
    .prepare(
      `SELECT release_id, tracklist, partial_mix_wanted_positions AS wanted
       FROM releases WHERE release_id IN (${marks})`,
    )
    .all(...releaseIds) as { release_id: number; tracklist: string | null; wanted: string | null }[];

  const pathsByRelease = new Map<number, string[]>();
  for (const row of db
    .prepare(`SELECT release_id, path FROM library_files WHERE release_id IN (${marks}) ORDER BY path`)
    .all(...releaseIds) as { release_id: number; path: string }[]) {
    const list = pathsByRelease.get(row.release_id) ?? [];
    list.push(row.path);
    pathsByRelease.set(row.release_id, list);
  }

  for (const row of rows) {
    const fullTracklist = readStoredTracklist(row.tracklist);
    if (fullTracklist === null || fullTracklist.length === 0) continue;
    const perRelease = coverageOf(fullTracklist, parseWantedPositions(row.wanted), pathsByRelease.get(row.release_id) ?? []);
    if (perRelease !== null) coverage.set(row.release_id, perRelease);
  }
  return coverage;
};

// Every album on disk that is short of its stored tracklist. One coverage pass for the whole collection, the
// same shape albumTrackCoverageFor already uses, so the Collection tab can offer a way back to a gap the user
// scrolled past. No tracklist means no answer: a release with nothing to measure against is not called short.
export const shortAlbumReleaseIds = (db: DatabaseSync): number[] => {
  const candidates = (
    db
      .prepare(
        `SELECT release_id FROM releases
         WHERE in_collection = 1 AND status = ? AND tracklist IS NOT NULL
         ORDER BY release_id`,
      )
      .all(RELEASE_STATUS.downloaded) as { release_id: number }[]
  ).map((row) => row.release_id);
  if (candidates.length === 0) return [];
  const coverage = albumTrackCoverageFor(db, candidates);
  return candidates.filter((releaseId) => {
    const perRelease = coverage.get(releaseId);
    return perRelease !== undefined && perRelease.covered < perRelease.total;
  });
};

// The Discogs positions the library does not cover yet. Private: the only caller is releasesWithFillableGap below,
// so the row's "can a source still fill this gap" answer and the per-candidate missing-file list in release-detail
// stay one rule rather than two copies of it.
const uncoveredPositions = (
  tracklist: readonly TracklistEntry[],
  libraryPaths: readonly string[],
): Set<string> => {
  const coveredPositions = new Set(
    coverTracklist(
      tracklist,
      libraryPaths.map((path) => ({ remoteFilename: path })),
    )
      .filter((track) => track.covered)
      .map((track) => track.position),
  );
  return new Set(tracklist.map((entry) => entry.position).filter((position) => !coveredPositions.has(position)));
};

// Which of a candidate's filenames fill a position the library still lacks. Empty means every file it holds is
// already on disk, so queueing it would only refile duplicates.
const missingFilenamesOf = (
  tracklist: readonly TracklistEntry[],
  uncovered: ReadonlySet<string>,
  filenames: readonly string[],
): Set<string> => {
  if (tracklist.length === 0) return new Set(filenames);
  return new Set(
    coverTracklist(
      tracklist,
      filenames.map((remoteFilename) => ({ remoteFilename })),
    )
      .filter((track) => track.covered && track.remoteFilename !== null && uncovered.has(track.position))
      .map((track) => track.remoteFilename as string),
  );
};

// The files of one source that would fill a hole in the library, and the ones it would only download twice.
// This is the same rule the row's "fill the gap" offer uses, applied at queue time so the second copy is never
// asked for: a file whose position is already covered is left out, and the caller reports it rather than sending
// it. Null when the album's length is unknown (no tracklist), which is not the same as "everything is covered":
// without a tracklist there is nothing to judge against, so the caller keeps the whole folder.
export type TrackSkip = {
  // Remote filenames to queue.
  wanted: Set<string>;
  // Remote filenames left out because the library already has that position.
  alreadyFiled: string[];
};

export const filedTracksOf = (
  db: DatabaseSync,
  releaseId: number,
  filenames: readonly string[],
): TrackSkip | null => {
  const row = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { tracklist: string | null }
    | undefined;
  const tracklist = readStoredTracklist(row?.tracklist ?? null);
  if (tracklist === null || tracklist.length === 0) return null;

  const paths = (
    db.prepare("SELECT path FROM library_files WHERE release_id = ? ORDER BY path").all(releaseId) as { path: string }[]
  ).map((entry) => entry.path);
  const uncovered = uncoveredPositions(tracklist, paths);
  if (uncovered.size === 0) return { wanted: new Set(), alreadyFiled: [...filenames] };

  const wanted = missingFilenamesOf(tracklist, uncovered, filenames);
  return { wanted, alreadyFiled: filenames.filter((name) => !wanted.has(name)) };
};

// Releases whose best source still holds tracks the library lacks. This is what lets the row offer the fix
// instead of "Open folder": the gap is not just visible, it is reachable. No tracklist means no answer — the
// row falls back to "Open folder" rather than promising a download that would refile what is already there.
export const releasesWithFillableGap = (db: DatabaseSync, releaseIds: readonly number[]): Set<number> => {
  const fillable = new Set<number>();
  if (releaseIds.length === 0) return fillable;
  const marks = releaseIds.map(() => "?").join(", ");

  const tracklistRows = db
    .prepare(`SELECT release_id, tracklist FROM releases WHERE release_id IN (${marks})`)
    .all(...releaseIds) as { release_id: number; tracklist: string | null }[];
  const pathsByRelease = new Map<number, string[]>();
  for (const row of db
    .prepare(`SELECT release_id, path FROM library_files WHERE release_id IN (${marks}) ORDER BY path`)
    .all(...releaseIds) as { release_id: number; path: string }[]) {
    const list = pathsByRelease.get(row.release_id) ?? [];
    list.push(row.path);
    pathsByRelease.set(row.release_id, list);
  }

  const uncoveredByRelease = new Map<number, { tracklist: TracklistEntry[]; uncovered: Set<string> }>();
  for (const row of tracklistRows) {
    const tracklist = readStoredTracklist(row.tracklist);
    if (tracklist === null || tracklist.length === 0) continue;
    const uncovered = uncoveredPositions(tracklist, pathsByRelease.get(row.release_id) ?? []);
    if (uncovered.size > 0) uncoveredByRelease.set(row.release_id, { tracklist, uncovered });
  }
  if (uncoveredByRelease.size === 0) return fillable;

  const filesByCandidate = filenamesByCandidateForReleases(db, [...uncoveredByRelease.keys()]);
  for (const [releaseId, { tracklist, uncovered }] of uncoveredByRelease) {
    for (const filenames of filesByCandidate.get(releaseId)?.values() ?? []) {
      if (missingFilenamesOf(tracklist, uncovered, filenames).size > 0) {
        fillable.add(releaseId);
        break;
      }
    }
  }
  return fillable;
};
