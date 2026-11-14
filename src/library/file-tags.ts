import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { loadTrack, saveTrack } from "@akabeko/music-metadata-editor";

import type { DiscogsClient } from "../discogs/client.ts";
import { readStoredTracklist, resolveTracklist } from "../discogs/tracklist-cache.ts";
import type { TracklistEntry } from "../discogs/tracklist.ts";
import { coverTracklist } from "../discogs/tracklist.ts";
import { audioFilesIn, claimedFolders, folderFor } from "./release-folder.ts";
import {
  genreLabelOf,
  mergeFillEmpty,
  trackNumberOf,
  type LogicalTagPatch,
} from "./tag-patch.ts";
import { writeWavInfoFillEmpty } from "./wav-info-tags.ts";

export type TagRow = {
  releaseId: number;
  folder: string | null;
  artist: string;
  title: string;
  genres: string | null;
  label: string | null;
  catalogNumber: string;
  releasedYear: number | null;
  tracklist: string | null;
};

const TAG_ROW_COLUMNS = `release_id AS releaseId, library_path AS folder, artist_normalized AS artist, title,
    genres, label, catalog_number AS catalogNumber, released_year AS releasedYear, tracklist`;

const TAG_ROWS_SQL = `SELECT ${TAG_ROW_COLUMNS}
  FROM releases
  WHERE status = 'downloaded'
    AND (library_path IS NOT NULL OR cover_url IS NOT NULL OR thumb_url IS NOT NULL)`;

export type TagSummary = {
  tagged: number;
  skipped: number;
  failed: number;
};

export type TagProgress = TagSummary & { running: boolean; done: number; total: number };

let progress: TagProgress = { running: false, done: 0, total: 0, tagged: 0, skipped: 0, failed: 0 };

export const readTagProgress = (): TagProgress => progress;

const extensionOf = (name: string): string => extname(name).toLowerCase();

const albumPatchOf = (row: TagRow): LogicalTagPatch => {
  const genre = genreLabelOf(row.genres);
  const patch: LogicalTagPatch = {
    album: row.title,
    albumArtist: row.artist,
    artist: row.artist,
  };
  if (genre !== undefined) patch.genre = genre;
  if (row.releasedYear !== null && row.releasedYear > 0) patch.year = row.releasedYear;
  if (row.label !== null && row.label.trim() !== "") patch.publisher = row.label.trim();
  if (row.catalogNumber.trim() !== "") patch.productId = row.catalogNumber.trim();
  return patch;
};

const trackPatchForFile = (
  row: TagRow,
  fileName: string,
  tracklist: readonly TracklistEntry[],
): LogicalTagPatch => {
  const base = albumPatchOf(row);
  if (tracklist.length === 0) return base;
  const coverage = coverTracklist(tracklist, [{ remoteFilename: fileName }]);
  const hit = coverage.find((entry) => entry.covered && entry.remoteFilename === fileName);
  if (hit === undefined) return base;
  const patch = { ...base, title: hit.title };
  const trackNumber = trackNumberOf(hit.position);
  if (trackNumber !== undefined) patch.trackNumber = trackNumber;
  return patch;
};

type FileTagResult = "tagged" | "skipped" | "failed";

const tagOneFile = async (path: string, patch: LogicalTagPatch): Promise<FileTagResult> => {
  const ext = extensionOf(path);
  if (ext === ".wav") {
    try {
      return writeWavInfoFillEmpty(path, patch) ? "tagged" : "skipped";
    } catch {
      return "failed";
    }
  }
  if (ext !== ".mp3" && ext !== ".flac" && ext !== ".aiff" && ext !== ".aif") return "skipped";
  try {
    const loaded = await loadTrack(path);
    const { track, changed } = mergeFillEmpty(loaded, patch);
    if (!changed) return "skipped";
    await saveTrack(track, { source: path });
    return "tagged";
  } catch {
    return "failed";
  }
};

type FolderTagResult = "tagged" | "skipped" | "failed";

const tagReleaseFolder = async (row: TagRow, folder: string, tracklist: readonly TracklistEntry[]): Promise<FolderTagResult> => {
  if (!existsSync(folder)) return "skipped";
  const names = audioFilesIn(folder);
  if (names === null) return "failed";
  if (names.length === 0) return "skipped";

  let tagged = 0;
  let skipped = 0;
  let failed = 0;
  for (const name of names) {
    const patch = trackPatchForFile(row, name, tracklist);
    const result = await tagOneFile(join(folder, name), patch);
    if (result === "tagged") tagged += 1;
    else if (result === "skipped") skipped += 1;
    else failed += 1;
  }
  if (tagged > 0) return "tagged";
  if (failed > 0 && skipped === 0) return "failed";
  if (failed > 0) return "tagged";
  return "skipped";
};

const tracklistForRow = async (
  db: DatabaseSync,
  row: TagRow,
  client: DiscogsClient | null | undefined,
  fetchTracklist: boolean,
): Promise<readonly TracklistEntry[]> => {
  const stored = readStoredTracklist(row.tracklist);
  if (stored !== null) return stored;
  if (!fetchTracklist || client === null || client === undefined) return [];
  try {
    return await resolveTracklist(db, client, row.releaseId);
  } catch {
    return [];
  }
};

export const fillMissingTags = async (
  db: DatabaseSync,
  options: { libraryDir?: string; discogsClient?: DiscogsClient | null } = {},
): Promise<TagSummary> => {
  if (progress.running) {
    return { tagged: progress.tagged, skipped: progress.skipped, failed: progress.failed };
  }
  const libraryDir = options.libraryDir ?? "";
  const rows = db.prepare(TAG_ROWS_SQL).all() as TagRow[];
  progress = { running: true, done: 0, total: rows.length, tagged: 0, skipped: 0, failed: 0 };
  try {
    for (const row of rows) {
      const folder = folderFor(row, libraryDir, claimedFolders(db, row.releaseId), existsSync);
      if (folder === null) {
        progress.skipped += 1;
      } else {
        const tracklist = await tracklistForRow(db, row, options.discogsClient, true);
        progress[(await tagReleaseFolder(row, folder, tracklist))] += 1;
      }
      progress.done += 1;
    }
  } finally {
    progress = { ...progress, running: false };
  }
  return { tagged: progress.tagged, skipped: progress.skipped, failed: progress.failed };
};

export const ensureFileTags = async (
  db: DatabaseSync,
  releaseId: number,
  libraryDir = "",
): Promise<boolean> => {
  const row = db.prepare(`SELECT ${TAG_ROW_COLUMNS} FROM releases WHERE release_id = ?`).get(releaseId) as TagRow | undefined;
  if (row === undefined) return false;
  const folder = folderFor(row, libraryDir, claimedFolders(db, releaseId), existsSync);
  if (folder === null) return false;
  const tracklist = await tracklistForRow(db, row, null, false);
  const result = await tagReleaseFolder(row, folder, tracklist);
  return result === "tagged";
};
