/**
 * Audit and repair the library index. Read-only unless --apply.
 *
 * Two independent problems, both left by a cleanup that renamed files on disk but never recorded them:
 *
 *   library_files   a row whose path names no file. `--apply` repoints it to where the file really sits
 *                   (cleaned name, or a folder whose " [id]" suffix was stripped). A row with no file
 *                   anywhere readable is reported as lost and never touched.
 *   downloads       a row whose local_path is still on an old library root, while the file is indexed under
 *                   the current one. `--apply` points it at the indexed path.
 *
 * Usage:
 *   npx tsx scripts/audit-library-paths.ts [path-to-app.db] [--apply]
 *   npx tsx scripts/audit-library-paths.ts --list
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { cleanFileName } from "../src/library/library-path.ts";

const args = process.argv.slice(2);
const dbPath =
  args.find((arg) => !arg.startsWith("--")) ?? join(homedir(), "Library/Application Support/darksoulseek", "app.db");
const apply = args.includes("--apply");
const db = new DatabaseSync(dbPath);

type Found = { path: string; releaseId: number; candidate: string };

const stripSuffix = (folder: string): string => folder.replace(/ \[\d+\]$/, "");

// The stored path, then the name cleanFileName produces, each in its own folder and in the suffix-stripped one.
// A cleanup strips folder suffixes and cleans file names, so any of those four is where the bytes can be.
const candidatesOf = (path: string): string[] => {
  const folder = dirname(path);
  const name = path.slice(folder.length + 1);
  const plain = stripSuffix(folder);
  return [...new Set([join(folder, cleanFileName(name)), join(plain, name), join(plain, cleanFileName(name))])];
};

const libraryDir = (db.prepare("SELECT value FROM settings WHERE key = 'library_dir'").get() as { value: string } | undefined)
  ?.value ?? "";

const rows = db.prepare("SELECT path, release_id AS releaseId FROM library_files").all() as {
  path: string;
  releaseId: number;
}[];

const repointable: Found[] = [];
const lost: Found[] = [];

for (const row of rows) {
  if (existsSync(row.path)) continue;
  const hit = candidatesOf(row.path).find((candidate) => existsSync(candidate));
  if (hit === undefined) lost.push({ ...row, candidate: "" });
  else repointable.push({ ...row, candidate: hit });
}

// A download whose local_path left the current library root while the file is indexed under it.
// The old root is the part ending in "/library", so the tail after it is what carries over to library_dir.
const indexed = new Set(rows.map((row) => row.path));
const staleDownloads: { id: number; from: string; to: string }[] = [];
const root = libraryDir.replace(/\/$/, "");
if (root !== "") {
  const outside = db
    .prepare("SELECT id, local_path AS localPath FROM downloads WHERE local_path IS NOT NULL AND local_path NOT LIKE ?")
    .all(`${root}/%`) as { id: number; localPath: string }[];
  for (const row of outside) {
    const marker = row.localPath.indexOf("/library/");
    if (marker === -1) continue;
    const tail = row.localPath.slice(marker + "/library/".length);
    const folder = `${root}/${tail.slice(0, tail.lastIndexOf("/"))}`;
    const candidates = candidatesOf(`${folder}/${tail.slice(tail.lastIndexOf("/") + 1)}`);
    const hit = candidates.find((candidate) => indexed.has(candidate) && existsSync(candidate));
    if (hit !== undefined) staleDownloads.push({ id: row.id, from: row.localPath, to: hit });
  }
}

const folderCount = (list: { path: string }[]): number => new Set(list.map((entry) => dirname(entry.path))).size;

if (apply) {
  // path is a primary key in library_files, so a row already at the target has to go first (the cleanup.ts order).
  const remove = db.prepare("DELETE FROM library_files WHERE path = ?");
  const moveFileRow = db.prepare("UPDATE library_files SET path = ? WHERE path = ?");
  const moveDownload = db.prepare("UPDATE downloads SET local_path = ? WHERE id = ?");
  db.exec("BEGIN");
  try {
    for (const entry of repointable) {
      remove.run(entry.candidate);
      moveFileRow.run(entry.candidate, entry.path);
    }
    for (const entry of staleDownloads) moveDownload.run(entry.to, entry.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

console.log({
  dbPath,
  applied: apply,
  libraryDir,
  rows: rows.length,
  foundAtStoredPath: rows.length - repointable.length - lost.length,
  repointed: repointable.length,
  repointedFolders: folderCount(repointable),
  lost: lost.length,
  lostFolders: folderCount(lost),
  staleDownloads: staleDownloads.length,
});

if (args.includes("--list")) {
  for (const entry of repointable) console.log(`REPOINT\t${entry.path}\n      -> ${entry.candidate}`);
  for (const entry of lost) console.log(`LOST\t${entry.path}`);
  for (const entry of staleDownloads) console.log(`DOWNLOAD\t${entry.from}\n      -> ${entry.to}`);
}
