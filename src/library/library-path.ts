import { existsSync, readdirSync, type Dirent } from "node:fs";
import { basename, extname, join } from "node:path";

import { libraryStemOf } from "../search/track-key.ts";

// Makes a name safe to use as one folder or file name on macOS, Linux, and Windows.
export const safePathSegment = (name: string): string => {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  return cleaned === "" ? "Unknown" : cleaned.slice(0, 200);
};

// Library layout is flat: libraryDir/"Artist - Title". A folder no release claims belongs to the user (an
// older rip, a hand-made folder), so a download joins it rather than creating a twin " [release_id]". The
// suffix is only for a name another release already owns. A release keeps the folder it was given the first
// time, so a retried move cannot split its files.
export const pickAlbumFolder = (
  libraryDir: string,
  artist: string,
  title: string,
  releaseId: number,
  ownFolder: string | null,
  claimedByOthers: ReadonlySet<string> = new Set(),
): string => {
  if (ownFolder !== null) return ownFolder;

  const base = safePathSegment(`${artist} - ${title}`);
  const plain = join(libraryDir, base);
  if (!claimedByOthers.has(plain)) return plain;

  return join(libraryDir, `${base.slice(0, 180)} [${releaseId}]`);
};

// Peers and rips leave junk in file names: website tags, underscores as separators, doubled or trailing
// spaces. Cleaning on the way into the library gives a stable name that still matches across sources.
const SITE_TAG = /[\s._-]*www\.[^\s/\\]*/gi;
// " (1)", " (2)" from a re-download of the same name. A peer's copy marker is not part of the track's title, and
// keeping it in the library made every later copy (" (3)", " (4)") read as a different track.
const COPY_SUFFIX = /\s*\(\d+\)$/;

const isJunkFile = (fileName: string): boolean => fileName.startsWith(".");

export const cleanFileName = (fileName: string): string => {
  // Hidden files (.DS_Store, ._resource forks) are the OS's, not the album's.
  if (isJunkFile(fileName)) return fileName;
  const extension = extname(fileName);
  const stem = basename(fileName, extension);
  const cleaned = stem
    .replace(SITE_TAG, "")
    .replace(COPY_SUFFIX, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    // Spaces and underscores only: a trailing dot or dash can be part of the name ("T.V.O.D.").
    .replace(/^[\s_]+|[\s_]+$/g, "");
  return cleaned === "" ? fileName : `${cleaned}${extension}`;
};

// Adds " (2)", " (3)", ... before the extension when a file name is taken.
export const uniqueFilePath = (folder: string, fileName: string): string => {
  const extension = extname(fileName);
  const stem = basename(fileName, extension);
  let candidate = join(folder, fileName);
  for (let counter = 2; existsSync(candidate); counter += 1) {
    candidate = join(folder, `${stem} (${counter})${extension}`);
  }
  return candidate;
};

// What an earlier file in this folder with the same name and size is: the same track, downloaded again.
const isSameContent = (path: string, bytes: number, size: (path: string) => number): boolean => {
  try {
    return size(path) === bytes;
  } catch {
    return false;
  }
};

const filesIn = (folder: string): Dirent[] => {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
};

// The name a file can be written under without asking the folder to hold its track twice. A file already there for
// the same track is found by its title, not its exact name: a retry, a failover or a second search that produced the
// same filename was renamed to " (2)" every time, so a downloaded album ended up with two or three copies of every
// track. The earlier file is reused when it is the same track, and the copy marker is not part of the title it was
// matched by. A track in another format (flac beside mp3) whose audio differs is the user's second format and is
// filed beside it, never dropped.
// Returns a path that already exists when the caller must reuse that file instead of moving over it.
export const targetForTrack = (
  folder: string,
  fileName: string,
  remoteName: string,
  bytes: number,
  artist: string | undefined,
  size: (path: string) => number,
): string => {
  // Two names for the same track: the peer's filename and the one written into the library. Either identifies the
  // file already there, because a peer that says "01 Free Will (2).flac" and one that says "01 - Free Will.flac"
  // are giving the same track two spellings, and both must find the copy on disk. This is checked before "is the
  // name free?", because a free name is exactly the case that used to be answered with a second copy of the track.
  const names = [libraryStemOf(remoteName, artist), libraryStemOf(fileName, artist)].filter((stem) => stem !== "");
  for (const entry of filesIn(folder)) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const twin = join(folder, entry.name);
    if (!names.includes(libraryStemOf(entry.name, artist))) continue;
    if (isSameContent(twin, bytes, size)) return twin;
  }

  const own = join(folder, fileName);
  if (!existsSync(own)) return own;

  // The track is here in another form with other audio (flac beside mp3, or a different pressing): the user's other
  // copy, so the new one joins it under a numbered name rather than replacing it.
  return uniqueFilePath(folder, fileName);
};

// The path a file is renamed to inside its own folder. Returns `current` when the name is already free or
// already taken by the file itself, so callers can compare and skip a no-op rename.
export const uniqueInFolder = (folder: string, fileName: string, current: string): string => {
  const extension = extname(fileName);
  const stem = basename(fileName, extension);
  let candidate = join(folder, fileName);
  let counter = 2;
  while (candidate !== current && existsSync(candidate)) {
    candidate = join(folder, `${stem} (${counter})${extension}`);
    counter += 1;
  }
  return candidate;
};
