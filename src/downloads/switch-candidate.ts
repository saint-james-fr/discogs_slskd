import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS } from "../db/schema.ts";
import { normalizeForMatch } from "../import/normalize.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { latestCompletedSearchId } from "../search/latest-search.ts";
import { rankedCandidateRows, type CandidateRow } from "../search/ranked-candidates.ts";
import type { DownloadDeps } from "./deps.ts";
import { formatMinutes, isOfflineFailure, skippedPeersAmong } from "./offline-peers.ts";
import { startDownload } from "./queue-downloads.ts";

type FailedRow = {
  id: number;
  remote_filename: string;
  candidate_id: number;
  peer_username: string;
  error_message: string | null;
};

type SourceFile = { id: number; remote_filename: string; size: number };

// A source the failed files can move to: a candidate of the latest search, with its files by track.
type Source = { candidate: CandidateRow; byTrack: Map<string, SourceFile> };

// Failed files of one source, and the files of that source that replace them.
type Assignment = { source: Source; rows: FailedRow[]; files: SourceFile[] };

// The track a file is: its name without folder, track number, extension and the artist when the name starts with it
// ("Artist - Title"). Matches the same track in another folder, whether or not its name repeats the artist.
export const trackKeyOf = (remoteFilename: string, artist?: string): string => {
  const baseName = remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;
  const withoutExtension = baseName.replace(/\.[^.]+$/, "");
  const track = normalizeForMatch(withoutExtension.replace(/^\s*\d{1,3}\s*[-.)_\s]+/, ""));
  const artistKey = artist === undefined ? "" : normalizeForMatch(artist);
  return artistKey !== "" && track.startsWith(`${artistKey} `) ? track.slice(artistKey.length + 1) : track;
};

const statusOf = (db: DatabaseSync, releaseId: number): string =>
  (db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string }).status;

export const artistOf = (db: DatabaseSync, releaseId: number): string =>
  (db.prepare("SELECT artist_normalized AS artist FROM releases WHERE release_id = ?").get(releaseId) as { artist: string })
    .artist;

const failedRowsOf = (db: DatabaseSync, releaseId: number): FailedRow[] =>
  db
    .prepare(
      `SELECT d.id, cf.remote_filename, c.id AS candidate_id, c.peer_username, d.error_message
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE d.release_id = ? AND d.state = 'failed'
       ORDER BY d.id`,
    )
    .all(releaseId) as FailedRow[];

// Tracks the release already has, from finished downloads and the library. A failed file of one of these is a
// duplicate copy the user asked for, not a missing track, so it is not sent to another source.
const ownedTracksOf = (db: DatabaseSync, releaseId: number, artist: string): Set<string> => {
  const rows = db
    .prepare(
      `SELECT cf.remote_filename AS name FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.release_id = ? AND d.state = 'completed'
       UNION ALL
       SELECT path AS name FROM library_files WHERE release_id = ?`,
    )
    .all(releaseId, releaseId) as { name: string }[];
  return new Set(rows.map((row) => trackKeyOf(row.name, artist)).filter((key) => key !== ""));
};

// A peer that failed for this release is marked here, in any search. Its candidates are never used for the release again.
const markFailedPeers = (db: DatabaseSync, failed: FailedRow[]): void => {
  const failedAt = new Date().toISOString();
  for (const candidateId of new Set(failed.map((row) => row.candidate_id))) {
    db.prepare("UPDATE candidates SET rejected_at = ? WHERE id = ? AND rejected_at IS NULL").run(failedAt, candidateId);
  }
};

// Peers that have candidates in the latest search and have not failed this release.
const peersOfLatestSearch = (db: DatabaseSync, releaseId: number): string[] => {
  const searchId = latestCompletedSearchId(db, releaseId);
  if (searchId === null) return [];
  return (
    db
      .prepare(
        "SELECT DISTINCT peer_username FROM candidates WHERE release_id = ? AND search_id = ? AND rejected_at IS NULL",
      )
      .all(releaseId, searchId) as { peer_username: string }[]
  ).map((row) => row.peer_username);
};

// Candidates of the latest search whose peer has not failed this release and is not in excluded, best first.
// Each source maps its files by track, so a hedge can find the same track it races.
export const untriedSources = (db: DatabaseSync, releaseId: number, artist: string, excluded: Set<string>): Source[] => {
  const searchId = latestCompletedSearchId(db, releaseId);
  if (searchId === null) return [];
  const failedPeers = new Set(
    (
      db
        .prepare("SELECT DISTINCT peer_username FROM candidates WHERE release_id = ? AND rejected_at IS NOT NULL")
        .all(releaseId) as { peer_username: string }[]
    ).map((row) => row.peer_username),
  );
  const filesOf = db.prepare("SELECT id, remote_filename, size FROM candidate_files WHERE candidate_id = ? ORDER BY id");
  return rankedCandidateRows(db, releaseId, searchId)
    .filter((candidate) => !failedPeers.has(candidate.peer_username) && !excluded.has(candidate.peer_username))
    .map((candidate) => {
      const byTrack = new Map<string, SourceFile>();
      for (const file of filesOf.all(candidate.id) as SourceFile[]) {
        const key = trackKeyOf(file.remote_filename, artist);
        if (key !== "" && !byTrack.has(key)) byTrack.set(key, file);
      }
      return { candidate, byTrack };
    });
};

// Gives each failed file to a source that has its track. The source that covers the most remaining tracks goes first,
// so an album stays with one peer when one peer has all of it. A file no source has is left out.
const assignSources = (sources: Source[], failed: FailedRow[], artist: string): Assignment[] => {
  const assignments: Assignment[] = [];
  // A track is planned once, whatever its format: two copies of one track would ask slskd for the same file twice.
  const planned = new Set<string>();
  let remaining = failed;
  while (remaining.length > 0) {
    let best: Assignment | null = null;
    for (const source of sources) {
      const matched: { row: FailedRow; file: SourceFile }[] = [];
      const seen = new Set<string>();
      for (const row of remaining) {
        const key = trackKeyOf(row.remote_filename, artist);
        const file = source.byTrack.get(key);
        if (file === undefined || planned.has(key) || seen.has(key)) continue;
        seen.add(key);
        matched.push({ row, file });
      }
      if (matched.length > (best?.rows.length ?? 0)) {
        best = { source, rows: matched.map((match) => match.row), files: matched.map((match) => match.file) };
      }
    }
    if (best === null) break;
    assignments.push(best);
    for (const row of best.rows) planned.add(trackKeyOf(row.remote_filename, artist));
    const taken = new Set(best.rows.map((row) => row.id));
    remaining = remaining.filter((row) => !taken.has(row.id));
  }
  return assignments;
};

// Moves the failed files of a release to other sources, whatever the failure: refused, timed out, errored, stalled, or
// never accepted by slskd. Files that finished from an earlier source stay. Returns how many downloads were started.
// A release that is not failed is left alone. Each pass marks the peers that failed, so the loop ends.
// The message when no source is left. Names the peers skipped as offline, and when the first of them returns.
const noSourceMessage = (missingCount: number, skipped: Map<string, number>): string => {
  const files = missingCount === 1 ? "the failed file" : `the ${missingCount} failed files`;
  if (skipped.size === 0) return `No other source in this search has ${files}. Retry to try the same source again.`;
  const soonest = Math.min(...skipped.values());
  const peers = skipped.size === 1 ? "1 peer is" : `${skipped.size} peers are`;
  return `No other source in this search has ${files}. ${peers} skipped as offline; the first returns in ${formatMinutes(soonest)}. Retry after that to use them.`;
};

export const failOverRelease = async (deps: DownloadDeps, releaseId: number): Promise<number> => {
  const { db } = deps;
  let started = 0;
  // Peers that answered offline during this call. Without this, a Redis outage (where skips are not stored) would send to them again.
  const offlineThisCall = new Set<string>();
  for (;;) {
    if (statusOf(db, releaseId) !== RELEASE_STATUS.failed) return started;
    const failed = failedRowsOf(db, releaseId);
    if (failed.length === 0) return started;
    // An offline peer is skipped for its window, not marked failed for the release (R5).
    const refused = failed.filter((row) => !isOfflineFailure(row.error_message));
    for (const row of failed) {
      if (isOfflineFailure(row.error_message)) offlineThisCall.add(row.peer_username);
    }
    markFailedPeers(db, refused);
    emitChange({ kind: "release", releaseId });

    const artist = artistOf(db, releaseId);
    const owned = ownedTracksOf(db, releaseId, artist);
    const missing = failed.filter((row) => !owned.has(trackKeyOf(row.remote_filename, artist)));
    if (missing.length === 0) return started;

    const skipped = await skippedPeersAmong(deps.clock, peersOfLatestSearch(db, releaseId));
    const excluded = new Set([...skipped.keys(), ...offlineThisCall]);
    const assignments = assignSources(untriedSources(db, releaseId, artist, excluded), missing, artist);
    if (assignments.length === 0) {
      logActivity(db, {
        level: "error",
        scope: "download",
        releaseId,
        message: noSourceMessage(missing.length, skipped),
      });
      return started;
    }

    const reason = missing.find((row) => row.error_message !== null)?.error_message ?? "unknown error";
    for (const { source, rows, files } of assignments) {
      logActivity(db, {
        level: "warn",
        scope: "download",
        releaseId,
        message: `Failed (${reason}). Sending ${files.length} ${files.length === 1 ? "file" : "files"} to ${source.candidate.peer_username}.`,
      });
      const target = { id: source.candidate.id, peer_username: source.candidate.peer_username };
      await startDownload(deps, releaseId, target, files, rows.map((row) => row.id));
      started += 1;
    }
  }
};
