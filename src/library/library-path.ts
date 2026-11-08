import { existsSync, readdirSync } from "node:fs";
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

const isNonEmptyDir = (path: string): boolean => existsSync(path) && readdirSync(path).length > 0;

// Library layout is flat: libraryDir/"Artist - Title". If that folder already has files,
// " [release_id]" is appended. A release keeps the folder it was given the first time, so a
// retried move cannot split its files.
export const pickAlbumFolder = (
  libraryDir: string,
  artist: string,
  title: string,
  releaseId: number,
  ownFolder: string | null,
): string => {
  if (ownFolder !== null) return ownFolder;

  const base = `${artist} - ${title}`;
  const plain = join(libraryDir, safePathSegment(base));
  if (!isNonEmptyDir(plain)) return plain;

  return join(libraryDir, `${safePathSegment(base).slice(0, 180)} [${releaseId}]`);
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
