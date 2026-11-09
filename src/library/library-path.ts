import { existsSync } from "node:fs";
import { basename, extname, join } from "node:path";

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
// " (1)", " (2)" from a re-download of the same name.
const COPY_SUFFIX = /\s*\((\d+)\)$/;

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
