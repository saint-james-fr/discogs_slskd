import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { emitChange } from "../live/events.ts";
import { cleanFileName, uniqueInFolder } from "./library-path.ts";

// Tidies a library this app already wrote: folders that carry a " [release_id]" suffix the app no longer
// adds, and file names peers left junk in. Read-only unless `apply` is true, because it moves real files.

export type ReleaseFolder = {
  releaseId: number;
  artist: string;
  title: string;
  libraryPath: string;
};

export type CleanupReport = {
  // Folders merged into the plain "Artist - Title" folder, and what moved with them.
  merged: { releaseId: number; from: string; to: string; moved: number; removed: number }[];
  // Files renamed inside their own folder.
  renamed: { releaseId: number; from: string; to: string }[];
  // Folders on disk no release points at. Left alone: guessing an owner is not safe.
  untracked: string[];
  // Releases pointing at a folder that is gone. Left alone: the files may have been moved by hand.
  dangling: { releaseId: number; path: string }[];
  // False when the plan was written to disk.
  dryRun: boolean;
};

const ID_SUFFIX = /^(.*) \[\d+\]$/;

const filesIn = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

// Same size, cheap enough to run over a whole library in a preview.
const sameSize = (left: string, right: string): boolean => {
  try {
    return existsSync(right) && statSync(left).size === statSync(right).size;
  } catch {
    return false;
  }
};

// Same size, then same bytes. A wrong "duplicate" here deletes a real file, so size alone is not enough
// when it actually acts. Anything unreadable counts as different, which keeps both copies.
const looksIdentical = (left: string, right: string): boolean => {
  if (!sameSize(left, right)) return false;
  try {
    // Same inode through a hard link, or the same path twice.
    if (statSync(left).ino === statSync(right).ino && statSync(left).dev === statSync(right).dev) return true;
    return readFileSync(left).equals(readFileSync(right));
  } catch {
    return false;
  }
};

// Moves every stored path individually. A move can rename a file, so a prefix swap is not enough.
const repointFile = (db: DatabaseSync, from: string, to: string): void => {
  // path is a primary key in library_files, so a row already at the target has to go first.
  db.prepare("DELETE FROM library_files WHERE path = ?").run(to);
  db.prepare("UPDATE library_files SET path = ? WHERE path = ?").run(to, from);
  db.prepare("UPDATE downloads SET local_path = ? WHERE local_path = ?").run(to, from);
};

// Folds one "Artist - Title [id]" folder into its plain sibling. A file the sibling already has under the
// same name and size is dropped instead of duplicated into it, and its row is repointed to the survivor.
// Names are cleaned on the way in, so a merged folder ends up as tidy as a freshly downloaded one.
// Moves are recorded into `fileMoves` as they happen: a rename refused mid-folder still leaves the earlier
// ones on disk, and the caller has to know about them.
const mergeInto = (
  from: string,
  to: string,
  fileMoves: Map<string, string>,
): { moved: number; removed: number } => {
  let moved = 0;
  let removed = 0;
  for (const name of filesIn(from)) {
    const source = join(from, name);
    const twin = join(to, name);
    if (looksIdentical(source, twin)) {
      unlinkSync(source);
      fileMoves.set(source, twin);
      removed += 1;
      continue;
    }
    const target = uniqueInFolder(to, cleanFileName(name), source);
    renameSync(source, target);
    fileMoves.set(source, target);
    moved += 1;
  }
  if (readdirSync(from).length === 0) rmdirSync(from);
  return { moved, removed };
};

type Plan = {
  // moved and removed are what the preview shows, and what apply overwrites with the real counts.
  merges: { releaseId: number; from: string; to: string; moved: number; removed: number }[];
  renames: { releaseId: number; from: string; to: string }[];
  untracked: string[];
  dangling: { releaseId: number; path: string }[];
};

const buildPlan = (db: DatabaseSync, libraryDir: string, folders: ReleaseFolder[]): Plan => {
  const claimed = new Map(folders.map((folder) => [folder.libraryPath, folder.releaseId]));
  const plan: Plan = { merges: [], renames: [], untracked: [], dangling: [] };

  for (const folder of folders) {
    if (!existsSync(folder.libraryPath)) {
      plan.dangling.push({ releaseId: folder.releaseId, path: folder.libraryPath });
      continue;
    }
    const match = ID_SUFFIX.exec(folder.libraryPath);
    if (match !== null) {
      // A plain folder another release owns is a real "two releases, one name" case. The suffix stays.
      const owner = claimed.get(match[1] ?? "");
      if (owner === undefined || owner === folder.releaseId) {
        const to = match[1] ?? "";
        const names = filesIn(folder.libraryPath);
        const removed = names.filter((name) => sameSize(join(folder.libraryPath, name), join(to, name))).length;
        plan.merges.push({
          releaseId: folder.releaseId,
          from: folder.libraryPath,
          to,
          moved: names.length - removed,
          removed,
        });
        // The move cleans these on the way in, so the preview counts them as renamed too.
        for (const name of names) {
          if (cleanFileName(name) !== name) {
            plan.renames.push({
              releaseId: folder.releaseId,
              from: join(folder.libraryPath, name),
              to: join(to, cleanFileName(name)),
            });
          }
        }
      }
      continue;
    }
    for (const name of filesIn(folder.libraryPath)) {
      if (cleanFileName(name) !== name) {
        plan.renames.push({
          releaseId: folder.releaseId,
          from: join(folder.libraryPath, name),
          to: join(folder.libraryPath, cleanFileName(name)),
        });
      }
    }
  }

  const known = new Set(folders.map((folder) => folder.libraryPath));
  for (const entry of readdirSync(libraryDir, { withFileTypes: true })) {
    if (entry.isDirectory() && !known.has(join(libraryDir, entry.name))) plan.untracked.push(entry.name);
  }
  return plan;
};

const writePaths = (
  db: DatabaseSync,
  plan: Plan,
  folderMoves: Map<string, string>,
  fileMoves: Map<string, string>,
): void => {
  const touched = new Set<number>([...plan.merges, ...plan.renames].map((entry) => entry.releaseId));
  withTransaction(db, () => {
    for (const [from, to] of folderMoves) {
      db.prepare("UPDATE releases SET library_path = ? WHERE library_path = ?").run(to, from);
    }
    for (const [from, to] of fileMoves) repointFile(db, from, to);
  });
  for (const releaseId of touched) emitChange({ kind: "release", releaseId });
};

export const readReleaseFolders = (db: DatabaseSync): ReleaseFolder[] =>
  db
    .prepare(
      "SELECT release_id AS releaseId, artist_normalized AS artist, title, library_path AS libraryPath FROM releases WHERE library_path IS NOT NULL",
    )
    .all() as ReleaseFolder[];

// Dry run by default. `apply: true` performs the moves, then rewrites the stored paths in one transaction.
export const cleanupLibrary = (
  db: DatabaseSync,
  libraryDir: string,
  options: { apply?: boolean } = {},
): CleanupReport => {
  const folders = readReleaseFolders(db);
  const plan = buildPlan(db, libraryDir, folders);
  const untracked = plan.untracked.sort();

  if (options.apply !== true) {
    return {
      merged: plan.merges,
      // Files inside a folder that is about to move are cleaned by the merge itself.
      renamed: plan.renames,
      untracked,
      dangling: plan.dangling,
      dryRun: true,
    };
  }

  const merged: CleanupReport["merged"] = [];
  const folderMoves = new Map<string, string>();
  const fileMoves = new Map<string, string>();
  const renamedReport: CleanupReport["renamed"] = [];

  // Renames land on disk one at a time, and a network volume can refuse one mid-run. Whatever already moved must
  // still be recorded, or the index names files that no longer exist and the next cleanup sees nothing to do.
  try {
    for (const merge of plan.merges) {
      if (!existsSync(merge.from)) continue;
      // No plain folder yet: create it so the files are cleaned on the way in, same as a merge.
      if (!existsSync(merge.to)) mkdirSync(merge.to, { recursive: true });
      const result = mergeInto(merge.from, merge.to, fileMoves);
      folderMoves.set(merge.from, merge.to);
      merged.push({ ...merge, moved: result.moved, removed: result.removed });
    }

    for (const rename of plan.renames) {
      if (!existsSync(rename.from)) continue;
      const target = uniqueInFolder(dirname(rename.from), basename(rename.to), rename.from);
      if (target === rename.from) continue;
      renameSync(rename.from, target);
      fileMoves.set(rename.from, target);
      renamedReport.push({ releaseId: rename.releaseId, from: rename.from, to: target });
    }
  } finally {
    writePaths(db, plan, folderMoves, fileMoves);
  }

  return { merged, renamed: renamedReport, untracked, dangling: plan.dangling, dryRun: false };
};
