import { readdirSync, type Dirent } from "node:fs";
import { extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { AUDIO_EXTENSIONS } from "../search/audio.ts";
import { safePathSegment } from "./library-path.ts";

export type LibraryReleaseRow = {
  releaseId: number;
  folder: string | null;
  artist: string;
  title: string;
};

export const LIBRARY_RELEASE_COLUMNS = `release_id AS releaseId, library_path AS folder, artist_normalized AS artist, title`;

export const claimedFolders = (db: DatabaseSync, exceptReleaseId: number): Set<string> => {
  const rows = db
    .prepare("SELECT library_path FROM releases WHERE library_path IS NOT NULL AND release_id != ?")
    .all(exceptReleaseId) as { library_path: string }[];
  return new Set(rows.map((row) => row.library_path));
};

export const folderFor = (
  row: LibraryReleaseRow,
  libraryDir: string,
  claimed: ReadonlySet<string>,
  exists: (path: string) => boolean,
): string | null => {
  if (row.folder !== null) return row.folder;
  const guess = join(libraryDir, safePathSegment(`${row.artist} - ${row.title}`));
  return claimed.has(guess) || !exists(guess) ? null : guess;
};

const extensionOf = (name: string): string => extname(name).toLowerCase();

// existsSync can succeed while readdir cannot (offline volume, macOS privacy, SMB quirks). Callers treat null as unreadable.
export const readFolderEntries = (folder: string): Dirent[] | null => {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return null;
  }
};

// Files the audio side knows about, so a stray image is not mistaken for a track.
export const audioFilesIn = (folder: string): string[] | null => {
  const entries = readFolderEntries(folder);
  if (entries === null) return null;
  return entries
    .filter((entry) => entry.isFile() && !entry.name.includes(".cover-tmp"))
    .filter((entry) => AUDIO_EXTENSIONS.has(extensionOf(entry.name).slice(1)))
    .map((entry) => entry.name);
};
