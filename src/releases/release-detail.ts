import type { DatabaseSync } from "node:sqlite";

import { parseStringArray } from "../db/json-array.ts";
import { DOWNLOAD_STATE, type DownloadState, type ReleaseStatus } from "../db/schema.ts";
import { earliestMovesOnByRelease, type MovesOn, type MovesOnKind, type QueuedMovesOn } from "../downloads/moves-on.ts";
import { telemetryFor, type Telemetry } from "../downloads/telemetry-store.ts";
import { etaSecondsOf, isStalled } from "../downloads/transfer-progress.ts";
import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { coverTracklist } from "../discogs/tracklist.ts";
import { latestCompletedSearchId } from "../search/latest-search.ts";
import { isContested } from "../search/resolution.ts";
import { isBelowFloor, type QualityTier } from "../search/audio.ts";
import { rankedCandidateRows } from "../search/ranked-candidates.ts";
import { checkFile, toCheckVerdict, type CandidateCheck, type FileVerdict } from "../search/transcode-check.ts";
import { loadMatchSettings } from "../settings/match-settings.ts";
import { releaseTrackSpineOf, type ReleaseTrackSpine } from "./track-alignment.ts";

export type CandidateFileView = {
  id: number;
  name: string;
  remoteFilename: string;
  size: number;
  extension: string;
  bitRate: number | null;
  bitDepth: number | null;
  sampleRate: number | null;
  length: number | null;
  check: FileVerdict;
};

export type CandidateView = {
  // 1 is the best candidate for this release. Same order as the search.
  rank: number;
  id: number;
  username: string;
  folder: string;
  folderName: string;
  fileCount: number;
  totalBytes: number;
  tier: string;
  uploadSpeed: number;
  hasFreeUploadSlot: boolean;
  queueLength: number;
  score: number;
  matchStrength: string;
  isChosen: boolean;
  // Sits below the quality floor from Settings, in that preference order. Still listed and queueable, just flagged.
  isBelowFloor: boolean;
  // Files this candidate holds that the library does not yet have, matched by Discogs title when the release
  // has a tracklist and by file name otherwise. Empty means every file here is already on disk. Drives the
  // per-track picker: the missing ones are the only ones worth queueing.
  missingFileIds: number[];
  check: CandidateCheck;
  files: CandidateFileView[];
};

export type DownloadView = {
  id: number;
  candidateFileId: number;
  name: string;
  size: number;
  state: DownloadState;
  errorMessage: string | null;
  localPath: string | null;
  // From the latest poll of slskd. Null until slskd reports the transfer.
  bytesTransferred: number | null;
  percentComplete: number | null;
  speedBps: number | null;
  // Seconds left at the current speed. Null unless the file is downloading and its speed is known.
  etaSeconds: number | null;
  // Downloading, but the byte count has not moved for a while. See STALL_AFTER_MS.
  stalled: boolean;
  peerUsername: string;
  // Queued files only: when the file moves on, and what happens then (see moves-on.ts).
  movesOnAt: string | null;
  movesOnKind: MovesOnKind | null;
  // Superseded files only: the row that replaced this one (a hedge winner, or the primary), and its peer.
  replacementId: number | null;
  replacedBy: string | null;
};

export type ReleaseDetail = {
  release: {
    releaseId: number;
    artist: string;
    title: string;
    catalogNumber: string;
    label: string | null;
    format: string | null;
    releasedYear: number | null;
    status: ReleaseStatus;
    statusMessage: string | null;
    libraryPath: string | null;
    // The earliest deadline among the release's queued files. Null when none is queued.
    movesOn: MovesOn | null;
    // Discogs metadata. Empty or null until the release has been enriched.
    genres: string[];
    styles: string[];
    coverUrl: string | null;
    country: string | null;
    // From the CSV. Null when the collection does not record them.
    mediaCondition: string | null;
    sleeveCondition: string | null;
    collectionNotes: string | null;
    // Set when the release is on the Discogs wantlist, with the date it was added there.
    wantlistAddedAt: string | null;
  };
  latestSearch: {
    id: number;
    state: string;
    responseCount: number;
    startedAt: string;
    finishedAt: string | null;
  } | null;
  candidates: CandidateView[];
  downloads: DownloadView[];
  // Files this app holds in the library for the release, from any source.
  libraryFileCount: number;
  // Same rule as the resolution dialog and contested Needs-you lane.
  hasContestedCandidates: boolean;
  trackSpine: ReleaseTrackSpine;
};

const lastSegment = (path: string): string => path.split(/[\\/]/).filter((part) => part !== "").pop() ?? path;

type ReleaseRow = {
  release_id: number;
  artist: string;
  title: string;
  catalog_number: string;
  label: string | null;
  format: string | null;
  released_year: number | null;
  status: ReleaseStatus;
  status_message: string | null;
  library_path: string | null;
  // JSON arrays, or null on a release that has not been enriched.
  genres: string | null;
  styles: string | null;
  cover_url: string | null;
  country: string | null;
  media_condition: string | null;
  sleeve_condition: string | null;
  collection_notes: string | null;
  wantlist_added_at: string | null;
  tracklist: string | null;
};

type FileRow = {
  id: number;
  candidate_id: number;
  remote_filename: string;
  size: number;
  extension: string;
  bit_rate: number | null;
  bit_depth: number | null;
  sample_rate: number | null;
  length: number | null;
};

type DownloadRow = {
  id: number;
  candidate_file_id: number;
  remote_filename: string;
  size: number;
  state: DownloadState;
  error_message: string | null;
  local_path: string | null;
  slskd_batch_id: string | null;
  hedge_of: number | null;
  peer_username: string;
};

// The row that replaced a superseded one: the hedge that won (for a primary), or the primary (for a hedge).
const replacementOf = (row: DownloadRow, rows: DownloadRow[]): DownloadRow | undefined =>
  rows.find((other) => other.hedge_of === row.id) ?? rows.find((other) => other.id === row.hedge_of);

// Everything the review panel needs for one release. Candidates come from the latest completed search only.
// telemetry holds the live progress of the pending downloads (see readPendingTelemetry).
// movesOn holds the countdown of each queued download (see movesOnByDownload).
export const getReleaseDetail = (
  db: DatabaseSync,
  releaseId: number,
  telemetry: Map<number, Telemetry>,
  movesOn: Map<number, QueuedMovesOn> = new Map(),
): ReleaseDetail | null => {
  const release = db
    .prepare(
      `SELECT release_id, artist, title, catalog_number, label, format, released_year, status, status_message,
              library_path, genres, styles, cover_url, country, media_condition, sleeve_condition, collection_notes,
              wantlist_added_at, tracklist
       FROM releases WHERE release_id = ?`,
    )
    .get(releaseId) as ReleaseRow | undefined;
  if (release === undefined) return null;

  const searchId = latestCompletedSearchId(db, releaseId);

  const latestSearchRow = db
    .prepare(
      "SELECT id, state, response_count, started_at, finished_at FROM searches WHERE release_id = ? ORDER BY id DESC LIMIT 1",
    )
    .get(releaseId) as
    | { id: number; state: string; response_count: number; started_at: string; finished_at: string | null }
    | undefined;

  const candidateRows = searchId === null ? [] : rankedCandidateRows(db, releaseId, searchId);
  const { tierOrder, floorTier } = loadMatchSettings(db);

  const fileRows = db
    .prepare(
      `SELECT cf.id, cf.candidate_id, cf.remote_filename, cf.size, cf.extension, cf.bit_rate, cf.bit_depth, cf.sample_rate, cf.length
       FROM candidate_files cf
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE c.release_id = ? AND c.search_id = ?
       ORDER BY cf.id`,
    )
    .all(releaseId, searchId ?? -1) as FileRow[];

  const filesByCandidate = new Map<number, CandidateFileView[]>();
  for (const row of fileRows) {
    const files = filesByCandidate.get(row.candidate_id) ?? [];
    files.push({
      id: row.id,
      name: lastSegment(row.remote_filename),
      remoteFilename: row.remote_filename,
      size: row.size,
      extension: row.extension,
      bitRate: row.bit_rate,
      bitDepth: row.bit_depth,
      sampleRate: row.sample_rate,
      length: row.length,
      check: checkFile({
        extension: row.extension,
        size: row.size,
        length: row.length,
        bitRate: row.bit_rate,
        bitDepth: row.bit_depth,
        sampleRate: row.sample_rate,
      }),
    });
    filesByCandidate.set(row.candidate_id, files);
  }

  const downloadRows = db
    .prepare(
      `SELECT d.id, d.candidate_file_id, cf.remote_filename, cf.size, d.state, d.error_message, d.local_path,
              d.slskd_batch_id, d.hedge_of, c.peer_username
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       JOIN candidates c ON c.id = cf.candidate_id
       WHERE d.release_id = ?
       ORDER BY d.id`,
    )
    .all(releaseId) as DownloadRow[];

  const libraryFileCount = (
    db.prepare("SELECT COUNT(*) AS n FROM library_files WHERE release_id = ?").get(releaseId) as { n: number }
  ).n;

  // Which of a candidate's files the library still lacks. Matching by file name alone misses the usual shape
  // ("01 Artist - Title.flac" on the wire, "Artist - Title/01 Title.flac" on disk), so this uses the same
  // coverTracklist rule that decides album completeness: a file is wanted when the track position it fills is
  // one the library does not cover. Without a stored tracklist there is nothing to match titles against, so
  // every file is wanted and the picker behaves exactly as it did before.
  const storedTracklist = readStoredTracklist(release.tracklist);
  const libraryPaths = (
    db.prepare("SELECT path FROM library_files WHERE release_id = ? ORDER BY path").all(releaseId) as { path: string }[]
  ).map((entry) => entry.path);
  const ownedPositions = new Set(
    storedTracklist === null
      ? []
      : coverTracklist(storedTracklist, libraryPaths.map((path) => ({ remoteFilename: path })))
          .filter((track) => track.covered)
          .map((track) => track.position),
  );
  const missingFileIdsOf = (files: readonly CandidateFileView[]): number[] => {
    if (storedTracklist === null || storedTracklist.length === 0) return files.map((file) => file.id);
    const filedByPosition = coverTracklist(
      storedTracklist,
      files.map((file) => ({ remoteFilename: file.remoteFilename })),
    ).filter((track) => track.covered && track.remoteFilename !== null);
    const wantedNames = new Set(
      filedByPosition.filter((track) => !ownedPositions.has(track.position)).map((track) => track.remoteFilename),
    );
    return files.filter((file) => wantedNames.has(file.remoteFilename)).map((file) => file.id);
  };

  const candidateViews = candidateRows.map((row, index) => ({
    rank: index + 1,
    id: row.id,
    username: row.peer_username,
    folder: row.directory,
    folderName: lastSegment(row.directory),
    fileCount: row.file_count,
    totalBytes: row.total_bytes,
    tier: row.quality_tier,
    uploadSpeed: row.upload_speed ?? 0,
    hasFreeUploadSlot: row.free_upload_slots === 1,
    queueLength: row.queue_length ?? 0,
    score: row.score,
    matchStrength: row.match_strength,
    isChosen: row.is_chosen === 1,
    isBelowFloor: isBelowFloor(tierOrder, row.quality_tier as QualityTier, floorTier),
    missingFileIds: missingFileIdsOf(filesByCandidate.get(row.id) ?? []),
    check: {
      verdict: toCheckVerdict(row.check_verdict),
      checkedFiles: row.check_checked_files ?? 0,
      suspectFiles: row.check_suspect_files ?? 0,
    },
    files: filesByCandidate.get(row.id) ?? [],
  }));

  const downloadViews = downloadRows.map((row) => {
    const completed = row.state === DOWNLOAD_STATE.completed;
    const sample = telemetryFor(telemetry, row.id, row.slskd_batch_id);
    const bytesTransferred = completed ? row.size : (sample?.bytesTransferred ?? null);
    const speedBps = sample?.speedBps ?? null;
    const deadline = movesOn.get(row.id);
    const replacement = row.state === DOWNLOAD_STATE.superseded ? replacementOf(row, downloadRows) : undefined;
    return {
      id: row.id,
      candidateFileId: row.candidate_file_id,
      name: lastSegment(row.remote_filename),
      size: row.size,
      state: row.state,
      errorMessage: row.error_message,
      localPath: row.local_path,
      bytesTransferred,
      percentComplete: completed ? 100 : (sample?.percentComplete ?? null),
      speedBps,
      etaSeconds:
        row.state === DOWNLOAD_STATE.downloading
          ? etaSecondsOf(row.size, bytesTransferred ?? 0, speedBps)
          : null,
      stalled: isStalled(row.state, sample?.progressChangedAt ?? null, new Date()),
      peerUsername: row.peer_username,
      movesOnAt: deadline?.at ?? null,
      movesOnKind: deadline?.kind ?? null,
      replacementId: replacement?.id ?? null,
      replacedBy: replacement?.peer_username ?? null,
    };
  });

  const trackSpine = releaseTrackSpineOf(db, releaseId, candidateViews, downloadViews);

  return {
    release: {
      releaseId: release.release_id,
      artist: release.artist,
      title: release.title,
      catalogNumber: release.catalog_number,
      label: release.label,
      format: release.format,
      releasedYear: release.released_year,
      status: release.status,
      statusMessage: release.status_message,
      libraryPath: release.library_path,
      movesOn: earliestMovesOnByRelease(movesOn.values()).get(releaseId) ?? null,
      genres: parseStringArray(release.genres),
      styles: parseStringArray(release.styles),
      coverUrl: release.cover_url,
      country: release.country,
      mediaCondition: release.media_condition,
      sleeveCondition: release.sleeve_condition,
      collectionNotes: release.collection_notes,
      wantlistAddedAt: release.wantlist_added_at,
    },
    latestSearch: latestSearchRow
      ? {
          id: latestSearchRow.id,
          state: latestSearchRow.state,
          responseCount: latestSearchRow.response_count,
          startedAt: latestSearchRow.started_at,
          finishedAt: latestSearchRow.finished_at,
        }
      : null,
    candidates: candidateViews,
    downloads: downloadViews,
    libraryFileCount,
    hasContestedCandidates:
      candidateRows.length >= 2 &&
      isContested(
        candidateRows[0],
        candidateRows,
        readStoredTracklist(release.tracklist)?.length ?? null,
      ),
    trackSpine,
  };
};
