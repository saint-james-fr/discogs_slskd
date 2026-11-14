import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { emitChange } from "../live/events.ts";
import { libraryStemOf } from "../search/track-key.ts";
import { cleanFileName, uniqueInFolder } from "./library-path.ts";

// Tidies a library this app already wrote: folders that carry a " [release_id]" suffix the app no longer
// adds, file names peers left junk in, and the byte-identical copies that made up an album twice. Read-only
// unless `apply` is true, because it moves and deletes real files.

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
  // Copies of a track already in the folder, deleted because their bytes are identical to the file kept.
  collapsed: { releaseId: number; kept: string; removed: string }[];
  // Folders on disk no release points at. Left alone: guessing an owner is not safe.
  untracked: string[];
  // Releases pointing at a folder that is gone. Left alone: the files may have been moved by hand.
  dangling: { releaseId: number; path: string }[];
  // Folders this process could not list. Reported, never acted on: another process on this machine (the user's
  // own shell, Finder) can read the same share, so a denial here says nothing about the share being unhealthy.
  unreadable: UnreadableFolder[];
  // False when the plan was written to disk.
  dryRun: boolean;
};

const ID_SUFFIX = /^(.*) \[\d+\]$/;
// " (2)", " (3)": the marker this app appended when a name was taken, and the one a peer leaves on a re-download.
const COPY_MARKER = /\s*\(\d+\)(?=\.[^.]+$)/;

// A folder this process cannot list. Not the same as an empty folder, and not the same as a share that is down:
// different processes on this machine can be granted different access to the same SMB mount (the shell one minute,
// EPERM for the server the next), so this is reported for the reader to act on, never inferred from.
export type UnreadableFolder = { releaseId: number; path: string; code: string; message: string };

const unreadableOf = (error: unknown): { code: string; message: string } => {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return { code: error.code, message: error.message };
  }
  return { code: "UNKNOWN", message: error instanceof Error ? error.message : String(error) };
};

// Every name in the folder, or null when it cannot be listed. Callers must treat null as "unknown", not "empty":
// a preview that reads an EPERM folder as empty plans a merge that would move nothing and report success.
const listFolder = (folder: string): string[] | null => {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {
    return null;
  }
};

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
  collapses: { releaseId: number; kept: string; removed: string }[];
  untracked: string[];
  dangling: { releaseId: number; path: string }[];
  // Folders the plan could not read. Nothing is planned for them: acting on a partial view is how a merge moves
  // half an album and reports success.
  unreadable: UnreadableFolder[];
};

// The byte-for-byte copies of one track inside a folder: a group of files that all hold the same audio, out of
// which one is kept. Membership is the same track key, then the same size, then the same bytes: the last two are
// what make a deletion safe, so a flac beside an mp3 of one track is never one of these.
const copyGroupsOf = (folder: string, names: readonly string[], artist: string): { kept: string; removed: string[] }[] => {
  const byTrack = new Map<string, string[]>();
  for (const name of names) {
    const key = libraryStemOf(name, artist);
    if (key === "") continue;
    const group = byTrack.get(key) ?? [];
    group.push(name);
    byTrack.set(key, group);
  }
  const groups: { kept: string; removed: string[] }[] = [];
  for (const names of byTrack.values()) {
    if (names.length < 2) continue;
    // The plainest name first, so "Song.flac" survives over "Song (2).flac" whatever the folder order was.
    const ordered = [...names].sort((left, right) => {
      const leftCopy = COPY_MARKER.test(left) ? 1 : 0;
      const rightCopy = COPY_MARKER.test(right) ? 1 : 0;
      return leftCopy - rightCopy || left.length - right.length || left.localeCompare(right);
    });
    const kept = ordered[0];
    if (kept === undefined) continue;
    const duplicates = ordered
      .slice(1)
      .filter((name) => looksIdentical(join(folder, kept), join(folder, name)));
    if (duplicates.length > 0) groups.push({ kept: join(folder, kept), removed: duplicates.map((name) => join(folder, name)) });
  }
  return groups;
};

const buildPlan = (db: DatabaseSync, libraryDir: string, folders: ReleaseFolder[]): Plan => {
  const claimed = new Map(folders.map((folder) => [folder.libraryPath, folder.releaseId]));
  const plan: Plan = { merges: [], renames: [], collapses: [], untracked: [], dangling: [], unreadable: [] };

  // Listed once per release folder, so the permission answer is the same for every step of the plan.
  const readOrReport = (folder: ReleaseFolder): string[] | null => {
    try {
      return filesIn(folder.libraryPath);
    } catch (error) {
      plan.unreadable.push({ releaseId: folder.releaseId, path: folder.libraryPath, ...unreadableOf(error) });
      return null;
    }
  };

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
        const names = readOrReport(folder);
        if (names === null) continue;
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
    // Copies of a track the folder already holds. The suffixed-folder case is handled by the merge above, so
    // this is the plain folder: the " (2)" files an earlier version of the app left behind.
    const names = readOrReport(folder);
    if (names === null) continue;
    for (const group of copyGroupsOf(folder.libraryPath, names, folder.artist)) {
      for (const removed of group.removed) {
        plan.collapses.push({ releaseId: folder.releaseId, kept: group.kept, removed });
      }
    }
    for (const name of names) {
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
  // The root itself can be refused while a subfolder is readable, or the other way round. Unknown, not empty: the
  // untracked list is then incomplete rather than wrong, and nothing is planned from it.
  let rootEntries: string[] = [];
  try {
    rootEntries = readdirSync(libraryDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    plan.unreadable.push({ releaseId: 0, path: libraryDir, ...unreadableOf(error) });
  }
  for (const name of rootEntries) {
    if (!known.has(join(libraryDir, name))) plan.untracked.push(name);
  }
  return plan;
};

const writePaths = (
  db: DatabaseSync,
  plan: Plan,
  folderMoves: Map<string, string>,
  fileMoves: Map<string, string>,
  collapsed: readonly CleanupReport["collapsed"][number][],
): void => {
  const touched = new Set<number>([...plan.merges, ...plan.renames, ...collapsed].map((entry) => entry.releaseId));
  withTransaction(db, () => {
    for (const [from, to] of folderMoves) {
      db.prepare("UPDATE releases SET library_path = ? WHERE library_path = ?").run(to, from);
    }
    for (const [from, to] of fileMoves) repointFile(db, from, to);
    // A deleted copy is no longer a file of the release. Its download row already points at the survivor (or at
    // nothing), and leaving the index row behind would make coverage count a file that is gone.
    for (const entry of collapsed) {
      db.prepare("DELETE FROM library_files WHERE path = ?").run(entry.removed);
    }
  });
  for (const releaseId of touched) emitChange({ kind: "release", releaseId });
};

const readReleaseFolders = (db: DatabaseSync): ReleaseFolder[] =>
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
      collapsed: plan.collapses,
      untracked,
      dangling: plan.dangling,
      unreadable: plan.unreadable,
      dryRun: true,
    };
  }

  const merged: CleanupReport["merged"] = [];
  const folderMoves = new Map<string, string>();
  const fileMoves = new Map<string, string>();
  const renamedReport: CleanupReport["renamed"] = [];
  const collapsedReport: CleanupReport["collapsed"] = [];
  // A folder that was refused while the plan was built can be refused again here. It joins `unreadable` rather
  // than throwing: one unreadable album must not abort a run over a whole library.
  const unreadable: UnreadableFolder[] = [...plan.unreadable];

  // Renames land on disk one at a time, and a network volume can refuse one mid-run. Whatever already moved must
  // still be recorded, or the index names files that no longer exist and the next cleanup sees nothing to do.
  try {
    for (const collapse of plan.collapses) {
      if (!existsSync(collapse.removed) || !existsSync(collapse.kept)) continue;
      // Re-checked at the moment of acting: the plan was built earlier, and this is a delete.
      if (!looksIdentical(collapse.kept, collapse.removed)) continue;
      try {
        unlinkSync(collapse.removed);
      } catch (error) {
        unreadable.push({ releaseId: collapse.releaseId, path: collapse.removed, ...unreadableOf(error) });
        continue;
      }
      fileMoves.set(collapse.removed, collapse.kept);
      collapsedReport.push(collapse);
    }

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
    writePaths(db, plan, folderMoves, fileMoves, collapsedReport);
  }

  return { merged, renamed: renamedReport, collapsed: collapsedReport, untracked, dangling: plan.dangling, unreadable, dryRun: false };
};
