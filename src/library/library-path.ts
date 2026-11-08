import { access, readdir } from "node:fs/promises";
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

// Existence as a boolean. access rejects on ENOENT, which is the answer, not an error.
export const pathExists = async (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const isNonEmptyDir = async (path: string): Promise<boolean> =>
  readdir(path).then(
    (entries) => entries.length > 0,
    () => false,
  );

// Library layout is flat: libraryDir/"Artist - Title". If that folder already has files,
// " [release_id]" is appended. A release keeps the folder it was given the first time, so a
// retried move cannot split its files.
export const pickAlbumFolder = async (
  libraryDir: string,
  artist: string,
  title: string,
  releaseId: number,
  ownFolder: string | null,
): Promise<string> => {
  if (ownFolder !== null) return ownFolder;

  const base = `${artist} - ${title}`;
  const plain = join(libraryDir, safePathSegment(base));
  if (!(await isNonEmptyDir(plain))) return plain;

  return join(libraryDir, `${safePathSegment(base).slice(0, 180)} [${releaseId}]`);
};

// Adds " (2)", " (3)", ... before the extension when a file name is taken.
export const uniqueFilePath = async (folder: string, fileName: string): Promise<string> => {
  const extension = extname(fileName);
  const stem = basename(fileName, extension);
  let candidate = join(folder, fileName);
  for (let counter = 2; await pathExists(candidate); counter += 1) {
    candidate = join(folder, `${stem} (${counter})${extension}`);
  }
  return candidate;
};
