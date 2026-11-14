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
// track.
//
// The contents are deliberately not compared. They cannot be: this app rewrites files after download (tags, embedded
// cover), so the size on disk stops matching the size the peer declared, and an equality test answers "different"
// for a file this app itself filed — which is how a re-download became a " (2)" copy every time. A track in another
// format is a different track key and never matches here, so it is kept beside this one rather than dropped.
//
// `addingSecondSource` is the one case where a second copy is wanted: the user asked for another source for a
// release already in the library (a different pressing, a better rip). Those files are filed under a numbered name
// so both copies stay. Everything else — a retry, a failover, a re-queue, a re-hunt — finds the track already there
// and reuses it, which is what stops an album from growing a copy of every track per attempt.
// Returns a path that already exists when the caller must reuse that file instead of moving over it.
export const targetForTrack = (
  folder: string,
  fileName: string,
  remoteName: string,
  artist: string | undefined,
  addingSecondSource: boolean,
): string => {
  const own = join(folder, fileName);
  if (addingSecondSource) return existsSync(own) ? uniqueFilePath(folder, fileName) : own;

  // Only a file of the *same format* is this track's copy. A flac and an mp3 of one title share a track key (the
  // key is the title), but they are two files the user wants, so one never stands in for the other.
  const wanted = [libraryStemOf(remoteName, artist), libraryStemOf(fileName, artist)].filter((stem) => stem !== "");
  const formatOf = (name: string): string => extname(name).toLowerCase();
  const format = formatOf(fileName);
  // The same track has arrived under its other spelling ("01 - X.flac" when "01 X.flac" is filed).
  if (existsSync(own)) return own;
  if (wanted.length > 0) {
    const spelling = filesIn(folder).find(
      (entry) =>
        entry.isFile() &&
        !entry.name.startsWith(".") &&
        formatOf(entry.name) === format &&
        wanted.includes(libraryStemOf(entry.name, artist)),
    );
    // Writing beside the old spelling would leave the index pointing at a file that is no longer there.
    if (spelling !== undefined) return join(folder, spelling.name);
  }

  // The name is taken by a *different* track: it keeps its file, and this one joins under a numbered name.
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
