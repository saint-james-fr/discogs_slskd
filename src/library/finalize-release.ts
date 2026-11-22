import { copyFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { readdir, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { DownloadDeps } from "../downloads/deps.ts";
import { readVolumeReachability, volumeOutageMessage } from "../downloads/volume-reachability.ts";
import { cleanFileName, pickAlbumFolder, targetForTrack } from "./library-path.ts";

type ReleaseRow = {
  artist_normalized: string;
  title: string;
  library_path: string | null;
};

type MoveRow = {
  id: number;
  remote_filename: string;
  size: number;
  staging_dir: string | null;
  local_path: string | null;
};

export type FinalizeResult = {
  libraryPath: string;
  moved: number;
  // Files whose track was already in the folder: the completed download was the same audio, so the file already
  // there is the one of record and the staged copy is not added.
  reused: number;
  // Completed downloads that filed nothing because another row of the release wrote the same file.
  covered: number;
};

const baseNameOf = (remoteFilename: string): string => remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;

// An earlier file of this release for the same track, by basename or by the library index. The index row is what a
// repeated attempt files its own file under, so it is checked first.
const libraryFileForTrack = (db: DownloadDeps["db"], releaseId: number, remoteFilename: string): string | null => {
  const want = baseNameOf(remoteFilename);
  const rows = db
    .prepare("SELECT path FROM library_files WHERE release_id = ?")
    .all(releaseId) as { path: string }[];
  // Basename match is enough: finalize already gated the volume, and re-statting remote library
  // paths here repeats the poll-time freeze we just removed from reconcile.
  for (const row of rows) {
    const name = row.path.split(/[\\/]/).pop() ?? row.path;
    if (name === want) return row.path;
  }
  return null;
};

// The path of a file this release already holds for the same track, from either table.
const filedFor = (db: DownloadDeps["db"], releaseId: number, remoteFilename: string): string | null => {
  const indexed = libraryFileForTrack(db, releaseId, remoteFilename);
  if (indexed !== null) return indexed;
  const want = baseNameOf(remoteFilename);
  const row = db
    .prepare(
      `SELECT d.local_path AS path FROM downloads d JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.release_id = ? AND d.local_path IS NOT NULL`,
    )
    .all(releaseId) as { path: string }[];
  return row.find((entry) => (entry.path.split(/[\\/]/).pop() ?? entry.path) === want)?.path ?? null;
};

// Rename is a move on one volume. Across volumes it falls back to copy and delete.
const moveFile = (source: string, target: string): void => {
  try {
    renameSync(source, target);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EXDEV") {
      copyFileSync(source, target);
      unlinkSync(source);
      return;
    }
    throw error;
  }
};

const mayIgnoreFsError = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "EPERM" || error.code === "EACCES" || error.code === "EBUSY");

export const removeIfEmpty = async (path: string): Promise<void> => {
  try {
    if ((await readdir(path)).length === 0) {
      await rmdir(path);
    }
  } catch (error) {
    // A folder that is already gone is the outcome the caller wanted, not a failure.
    if ((error as { code?: string }).code === "ENOENT") return;
    if (mayIgnoreFsError(error)) return;
    throw error;
  }
};

// Folders other releases already own. An unclaimed folder on disk is the user's, so a download joins it.
const claimedFolders = (db: DownloadDeps["db"], exceptReleaseId: number): Set<string> =>
  new Set(
    (
      db
        .prepare("SELECT library_path FROM releases WHERE library_path IS NOT NULL AND release_id != ?")
        .all(exceptReleaseId) as { library_path: string }[]
    ).map((row) => row.library_path),
  );

// Moves every completed file of a release into its library folder. Files already moved by an
// earlier attempt are skipped, so a failed move can be retried. The caller sets the release status.
export const finalizeRelease = async (deps: DownloadDeps, releaseId: number): Promise<FinalizeResult> => {
  const reachability = await readVolumeReachability(
    {
      downloadsDir: deps.downloadsDir,
      libraryDir: deps.libraryDir,
      incompleteDir: deps.incompleteDir,
    },
    deps.freeSpace,
  );
  if (!reachability.ok) {
    throw new Error(volumeOutageMessage(reachability));
  }

  const { db } = deps;
  const release = db
    .prepare("SELECT artist_normalized, title, library_path FROM releases WHERE release_id = ?")
    .get(releaseId) as ReleaseRow | undefined;
  if (release === undefined) {
    throw new Error(`Release ${releaseId} not found`);
  }

  const rows = db
    .prepare(
      `SELECT d.id, cf.remote_filename, cf.size, d.staging_dir, d.local_path
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.release_id = ? AND d.state = 'completed'
       ORDER BY d.id`,
    )
    .all(releaseId) as MoveRow[];
  if (rows.length === 0) {
    throw new Error("No completed files to move");
  }

  const folder = pickAlbumFolder(
    deps.libraryDir,
    release.artist_normalized,
    release.title,
    releaseId,
    release.library_path,
    claimedFolders(db, releaseId),
  );
  mkdirSync(folder, { recursive: true });
  db.prepare("UPDATE releases SET library_path = ? WHERE release_id = ?").run(folder, releaseId);

  // Check every file that still has to move before the library is touched, so a missing file cannot
  // cost the earlier download.
  const pending: { row: MoveRow; source: string }[] = [];
  const now = () => new Date().toISOString();
  for (const row of rows) {
    if (row.local_path !== null && existsSync(row.local_path)) continue;

    const source =
      row.staging_dir === null
        ? null
        : join(deps.downloadsDir, row.staging_dir, baseNameOf(row.remote_filename));
    if (source !== null && existsSync(source)) {
      pending.push({ row, source });
      continue;
    }

    const alreadyFiled = filedFor(db, releaseId, row.remote_filename);
    if (alreadyFiled !== null) {
      if (row.local_path !== alreadyFiled) {
        db.prepare("UPDATE downloads SET local_path = ?, updated_at = ? WHERE id = ?").run(alreadyFiled, now(), row.id);
      }
      continue;
    }

    if (row.staging_dir === null) {
      throw new Error(`Download ${row.id} has no staging folder`);
    }
    throw new Error(`Downloaded file not found on disk: ${baseNameOf(row.remote_filename)}`);
  }

  // An attempt that finds its track already in the folder adds nothing: this app filed it already, so a second copy
  // would only make the folder longer. `covered` counts them so the caller can say what it skipped. Checked inside
  // the loop too, because a release can carry two rows for one track (hedging and failover write one row per source).
  //
  // A second source the user asked for is the exception: that batch files beside the first copy under a numbered
  // name, which is the whole point of choosing another pressing.
  const addingSecondSource =
    (
      db.prepare("SELECT adding_second_source AS flag FROM releases WHERE release_id = ?").get(releaseId) as
        | { flag: number }
        | undefined
    )?.flag === 1;
  // A move can throw midway through a batch, and clearing the flag at the end alone would leave it set: the next
  // retry would then be treated as one more second source, copying every track a second time. Cleared here, before
  // anything is read from it, since `addingSecondSource` above already holds this batch's answer.
  if (addingSecondSource) {
    db.prepare("UPDATE releases SET adding_second_source = 0 WHERE release_id = ?").run(releaseId);
  }
  const coveredPaths = new Set<string>();
  let moved = 0;
  let reused = 0;
  let covered = 0;
  for (const { row, source } of pending) {
    const target = targetForTrack(
      folder,
      cleanFileName(baseNameOf(row.remote_filename)),
      baseNameOf(row.remote_filename),
      release.artist_normalized,
      addingSecondSource,
    );
    if (coveredPaths.has(target)) {
      // Two rows of one batch for one track (two sources, one filename each): the first was filed under the plain
      // name, so this is its copy. Deleting the staged file is what the reuse below does, and dropping the row only
      // by path left the second staging folder holding a file forever.
      unlinkSync(source);
      covered += 1;
      continue;
    }
    if (existsSync(target)) {
      // The name belongs to this track (targetForTrack only returns a taken name for a copy of it), so the file
      // already there is the one of record and this download is a duplicate of it.
      unlinkSync(source);
      db.prepare("UPDATE downloads SET local_path = ?, updated_at = ? WHERE id = ?").run(target, now(), row.id);
      db.prepare("INSERT OR IGNORE INTO library_files (path, release_id) VALUES (?, ?)").run(target, releaseId);
      coveredPaths.add(target);
      reused += 1;
      continue;
    }
    moveFile(source, target);
    db.prepare("UPDATE downloads SET local_path = ?, updated_at = ? WHERE id = ?").run(target, now(), row.id);
    db.prepare("INSERT OR REPLACE INTO library_files (path, release_id) VALUES (?, ?)").run(target, releaseId);
    coveredPaths.add(target);
    moved += 1;
  }

  // Remove the now-empty staging folders: <downloads>/release-<id>/<batch>, then release-<id>.
  const stagingDirs = new Set(rows.map((row) => row.staging_dir).filter((dir): dir is string => dir !== null));
  for (const stagingDir of stagingDirs) {
    const staging = join(deps.downloadsDir, stagingDir);
    await removeIfEmpty(staging);
    await removeIfEmpty(dirname(staging));
  }

  // The batch this flag described is filed.
  return { libraryPath: folder, moved, reused, covered };
};
