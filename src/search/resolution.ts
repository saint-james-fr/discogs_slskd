import type { DatabaseSync } from "node:sqlite";

import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { coverTracklist, type TracklistEntry } from "../discogs/tracklist.ts";
import { expectedFileCount, isIncomplete } from "./completeness.ts";
import { latestCompletedSearchId } from "./latest-search.ts";
import { rankedCandidateRows, type CandidateRow } from "./ranked-candidates.ts";

// How many candidates the resolution modal puts side by side. Enough to show the trade-off without a table
// of scrolling columns; the panel shows every candidate after.
export const RESOLUTION_COLUMNS = 3;

export type ResolutionTrack = { position: string; title: string; covered: boolean };

export type ResolutionCandidate = {
  id: number;
  rank: number;
  username: string;
  folderName: string;
  fileCount: number;
  totalBytes: number;
  tier: string;
  fileNames: string[];
  // Per track of the Discogs tracklist, in order. Empty until the tracklist has been fetched.
  tracks: ResolutionTrack[];
  // Tracks the folder has, out of the tracklist length. Null without a tracklist.
  coveredCount: number | null;
  // Fewer files than a complete copy of this release holds, whatever the tracklist says.
  isIncomplete: boolean;
};

export type Resolution = {
  releaseId: number;
  artist: string;
  title: string;
  candidates: ResolutionCandidate[];
  // Null until the Discogs tracklist has been fetched for this release.
  tracklist: TracklistEntry[] | null;
  // What a complete copy looks like, judged by the peers that answered. Null when nobody offered an album.
  expectedFiles: number | null;
  // True when the top candidate is short of files another candidate has, in another quality tier. The row shows
  // the dialog instead of sending, because the ranking alone cannot settle quality against completeness.
  isContested: boolean;
};

const lastSegment = (path: string): string => path.split(/[\\/]/).filter((part) => part !== "").pop() ?? path;

const fileRowsOf = (
  db: DatabaseSync,
  releaseId: number,
  searchId: number,
): Map<number, { remoteFilename: string }[]> => {
  const rows = db
    .prepare(
      `SELECT cf.candidate_id, cf.remote_filename
       FROM candidate_files cf
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE c.release_id = ? AND c.search_id = ?
       ORDER BY cf.id`,
    )
    .all(releaseId, searchId) as { candidate_id: number; remote_filename: string }[];
  const byCandidate = new Map<number, { remoteFilename: string }[]>();
  for (const row of rows) {
    const files = byCandidate.get(row.candidate_id) ?? [];
    files.push({ remoteFilename: row.remote_filename });
    byCandidate.set(row.candidate_id, files);
  }
  return byCandidate;
};

// A candidate in another quality tier holds meaningfully more files than the top one. Same tier is left out:
// two FLAC folders of the same album differing by one file is not a decision worth interrupting for.
const CONTESTED_MARGIN = 1.2;

type Contendable = { id: number; file_count: number; quality_tier: string };

// True when the top-ranked candidate is short of files a candidate in another quality tier holds, AND is genuinely
// missing tracks against what the peers agree a complete copy holds.
// Both halves are needed. The tier half alone flags another edition that simply has more versions on it (a maxi
// single against a 2-track 7"), and holding those leaves the bulk send with nothing to do. The completeness half
// alone misses a full-looking folder that is missing the B-side. Together, they mark the releases where the ranking
// cannot answer: better quality, fewer tracks, and a peer that proves the tracks exist.
export const isContested = (top: Contendable | undefined, candidates: readonly Contendable[]): boolean => {
  if (top === undefined) return false;
  if (!isIncomplete(top.file_count, expectedFileCount(candidates.map((candidate) => candidate.file_count)))) {
    return false;
  }
  return candidates.some(
    (candidate) =>
      candidate.id !== top.id &&
      candidate.quality_tier !== top.quality_tier &&
      candidate.file_count >= top.file_count * CONTESTED_MARGIN,
  );
};

// What the resolution dialog shows for one release: the best candidates, each with the tracks it holds.
// Files come from the latest completed search. The tracklist is read from the releases row and may be null,
// in which case the dialog offers to fetch it rather than blocking the download.
export const getResolution = (db: DatabaseSync, releaseId: number): Resolution | null => {
  const release = db.prepare("SELECT artist, title, tracklist FROM releases WHERE release_id = ?").get(releaseId) as
    | { artist: string; title: string; tracklist: string | null }
    | undefined;
  if (release === undefined) return null;

  const tracklist = readStoredTracklist(release.tracklist);
  const searchId = latestCompletedSearchId(db, releaseId);
  const ranked = searchId === null ? [] : rankedCandidateRows(db, releaseId, searchId);
  const filesByCandidate =
    searchId === null ? new Map<number, { remoteFilename: string }[]>() : fileRowsOf(db, releaseId, searchId);
  const expectedFiles = expectedFileCount(ranked.map((candidate) => candidate.file_count));
  return {
    releaseId,
    artist: release.artist,
    title: release.title,
    candidates: ranked.slice(0, RESOLUTION_COLUMNS).map((row, index) => {
      const files = filesByCandidate.get(row.id) ?? [];
      const tracks = tracklist === null ? [] : coverTracklist(tracklist, files);
      return {
        id: row.id,
        rank: index + 1,
        username: row.peer_username,
        folderName: lastSegment(row.directory),
        fileCount: row.file_count,
        totalBytes: row.total_bytes,
        tier: row.quality_tier,
        fileNames: files.map((file) => lastSegment(file.remoteFilename)),
        tracks,
        coveredCount: tracklist === null ? null : tracks.filter((track) => track.covered).length,
        isIncomplete: isIncomplete(row.file_count, expectedFiles),
      };
    }),
    tracklist,
    expectedFiles,
    isContested: isContested(ranked[0], ranked),
  };
};
