import { copyFile, mkdir, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { DownloadDeps } from "../downloads/deps.ts";
import { pathExists, pickAlbumFolder, uniqueFilePath } from "./library-path.ts";

type ReleaseRow = {
  artist_normalized: string;
  title: string;
  library_path: string | null;
};

type MoveRow = {
  id: number;
  remote_filename: string;
  staging_dir: string | null;
  local_path: string | null;
};

export type FinalizeResult = {
  libraryPath: string;
  moved: number;
};

const baseNameOf = (remoteFilename: string): string => remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;

// Rename is a move on one volume. Across volumes it falls back to copy and delete.
const moveFile = async (source: string, target: string): Promise<void> => {
  try {
    await rename(source, target);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EXDEV") {
      // copyFile awaits the whole write, so the unlink cannot land before the data is on disk.
      await copyFile(source, target);
      await unlink(source);
      return;
    }
    throw error;
  }
};

export const removeIfEmpty = async (path: string): Promise<void> => {
  const empty = await readdir(path).then(
    (entries) => entries.length === 0,
    () => false,
  );
  if (empty) await rmdir(path);
};

// Moves every completed file of a release into its library folder. Files already moved by an
// earlier attempt are skipped, so a failed move can be retried. The caller sets the release status.
export const finalizeRelease = async (deps: DownloadDeps, releaseId: number): Promise<FinalizeResult> => {
  const { db } = deps;
  const release = db
    .prepare("SELECT artist_normalized, title, library_path FROM releases WHERE release_id = ?")
    .get(releaseId) as ReleaseRow | undefined;
  if (release === undefined) {
    throw new Error(`Release ${releaseId} not found`);
  }

  const rows = db
    .prepare(
      `SELECT d.id, cf.remote_filename, d.staging_dir, d.local_path
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.release_id = ? AND d.state = 'completed'
       ORDER BY d.id`,
    )
    .all(releaseId) as MoveRow[];
  if (rows.length === 0) {
    throw new Error("No completed files to move");
  }

  const folder = await pickAlbumFolder(
    deps.libraryDir,
    release.artist_normalized,
    release.title,
    releaseId,
    release.library_path,
  );
  await mkdir(folder, { recursive: true });
  db.prepare("UPDATE releases SET library_path = ? WHERE release_id = ?").run(folder, releaseId);

  // Check every file that still has to move before the library is touched, so a missing file cannot
  // cost the earlier download.
  const pending: { row: MoveRow; source: string }[] = [];
  for (const row of rows) {
    if (row.local_path !== null && (await pathExists(row.local_path))) continue;
    if (row.staging_dir === null) {
      throw new Error(`Download ${row.id} has no staging folder`);
    }

    const source = join(deps.downloadsDir, row.staging_dir, baseNameOf(row.remote_filename));
    if (!(await pathExists(source))) {
      throw new Error(`Downloaded file not found on disk: ${baseNameOf(row.remote_filename)}`);
    }
    pending.push({ row, source });
  }

  // Files from an earlier source stay in the folder. A name already taken gets " (2)" from uniqueFilePath.
  let moved = 0;
  for (const { row, source } of pending) {
    const target = await uniqueFilePath(folder, baseNameOf(row.remote_filename));
    await moveFile(source, target);
    db.prepare("UPDATE downloads SET local_path = ?, updated_at = ? WHERE id = ?").run(
      target,
      new Date().toISOString(),
      row.id,
    );
    db.prepare("INSERT OR REPLACE INTO library_files (path, release_id) VALUES (?, ?)").run(target, releaseId);
    moved += 1;
  }

  // Remove the now-empty staging folders: <downloads>/release-<id>/<batch>, then release-<id>.
  const stagingDirs = new Set(rows.map((row) => row.staging_dir).filter((dir): dir is string => dir !== null));
  for (const stagingDir of stagingDirs) {
    const staging = join(deps.downloadsDir, stagingDir);
    await removeIfEmpty(staging);
    await removeIfEmpty(dirname(staging));
  }

  return { libraryPath: folder, moved };
};
