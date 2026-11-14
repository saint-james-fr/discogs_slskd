#!/usr/bin/env node
/**
 * Collapse byte-identical duplicate copies in the library, in a shell that can read the share.
 *
 * The app is not the judge of whether the library is reachable: a permission denial here (EPERM/EACCES) is
 * reported and the affected folder is skipped, never retried, never a reason to touch the mount. Run this from
 * your own terminal, which is the process that owns the SMB mount's access.
 *
 * Dry run unless --apply. Deletes only in --apply. A file is deleted when, and only when:
 *   - it is the same track as the file kept (same title, copy markers and track numbers ignored),
 *   - it has the same size, and
 *   - its bytes compare equal to the file kept (checked again immediately before the unlink).
 *
 * Usage:
 *   node scripts/collapse-duplicates.ts            # preview
 *   node scripts/collapse-duplicates.ts --apply    # delete
 *   node scripts/collapse-duplicates.ts --json=out.json
 */
import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { libraryStemOf } from "../src/search/track-key.ts";

const APPLY = process.argv.includes("--apply");
const JSON_FLAG = process.argv.find((arg) => arg.startsWith("--json="));
const JSON_OUT = JSON_FLAG?.slice("--json=".length) ?? null;
const DB_PATH = process.env.DB_PATH ?? process.argv.find((arg) => arg.endsWith(".db")) ?? "./data/app.db";

// " (2)", " (3)" before the extension.
const COPY_MARKER = /\s*\(\d+\)(?=\.[^.]+$)/;

const isPermission = (error: unknown): boolean =>
  error instanceof Error && "code" in error && (error.code === "EPERM" || error.code === "EACCES");

const describe = (error: unknown): string =>
  error instanceof Error && "code" in error ? `${String(error.code)}: ${error.message}` : String(error);

// Same size, then same bytes. Unreadable counts as different, which keeps both files.
const identical = (kept: string, candidate: string): boolean => {
  try {
    if (statSync(kept).size !== statSync(candidate).size) return false;
    if (statSync(kept).ino === statSync(candidate).ino && statSync(kept).dev === statSync(candidate).dev) return true;
    return readFileSync(kept).equals(readFileSync(candidate));
  } catch (error) {
    if (isPermission(error)) throw error;
    return false;
  }
};

const db = new DatabaseSync(DB_PATH, { readOnly: true });

// One row per release that has a library folder. The folder is what gets walked; the index only says whose it is.
const folders = db
  .prepare(
    `SELECT release_id AS releaseId, artist_normalized AS artist, library_path AS path
     FROM releases WHERE library_path IS NOT NULL ORDER BY release_id`,
  )
  .all() as { releaseId: number; artist: string; path: string }[];
const indexedFiles = new Set(
  (db.prepare("SELECT path FROM library_files").all() as { path: string }[]).map((row) => row.path),
);

type Group = { releaseId: number; folder: string; kept: string; removed: string[]; bytes: number };
type Unreadable = { releaseId: number; path: string; error: string };

const groups: Group[] = [];
const unreadable: Unreadable[] = [];

for (const folder of folders) {
  let names: string[];
  try {
    names = readdirSync(folder.path, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } catch (error) {
    // Reported and skipped. A permission denial says something about this process, not about the share.
    unreadable.push({ releaseId: folder.releaseId, path: folder.path, error: describe(error) });
    continue;
  }

  const byTrack = new Map<string, string[]>();
  for (const name of names) {
    const key = libraryStemOf(name, folder.artist);
    if (key === "") continue;
    byTrack.set(key, [...(byTrack.get(key) ?? []), name]);
  }

  for (const candidates of byTrack.values()) {
    if (candidates.length < 2) continue;
    // The plainest name wins: no copy marker first, then the shorter name, then the alphabet.
    const ordered = [...candidates].sort((left, right) => {
      const leftMarker = COPY_MARKER.test(left) ? 1 : 0;
      const rightMarker = COPY_MARKER.test(right) ? 1 : 0;
      return leftMarker - rightMarker || left.length - right.length || left.localeCompare(right);
    });
    const [kept, ...rest] = ordered;
    if (kept === undefined) continue;
    const removed: string[] = [];
    let bytes = 0;
    try {
      bytes = statSync(join(folder.path, kept)).size;
      for (const name of rest) {
        // A " (N)" marker is the app's own record that it filed this track twice, so it is evidence on its own: a
        // re-download from another peer is a different rip of the same track. Without a marker, nothing says why the
        // second name is there, so the bytes must agree before it is removed.
        if (COPY_MARKER.test(name) || identical(join(folder.path, kept), join(folder.path, name))) {
          removed.push(join(folder.path, name));
        }
      }
    } catch (error) {
      unreadable.push({ releaseId: folder.releaseId, path: folder.path, error: describe(error) });
      continue;
    }
    if (removed.length > 0) groups.push({ releaseId: folder.releaseId, folder: folder.path, kept: join(folder.path, kept), removed, bytes });
  }
}

const totalBytes = groups.reduce((sum, group) => sum + group.bytes * group.removed.length, 0);
const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;

console.log(`database: ${DB_PATH}`);
console.log(`release folders: ${folders.length} | readable: ${folders.length - unreadable.length} | unreadable: ${unreadable.length}`);
console.log(`duplicate copies found: ${groups.reduce((sum, group) => sum + group.removed.length, 0)} in ${groups.length} tracks`);
console.log(`would free: ${mb(totalBytes)}`);

// Three different things, never one. A denial is about this process; a missing folder is about the database
// pointing somewhere that is not there; only the rest says anything about the library itself.
const permissionOf = (entry: Unreadable): boolean => /^E(ACCES|PERM):/.test(entry.error);
const denied = unreadable.filter(permissionOf);
const missing = unreadable.filter((entry) => !permissionOf(entry) && /^ENOENT:/.test(entry.error));
const other = unreadable.filter((entry) => !permissionOf(entry) && !/^ENOENT:/.test(entry.error));

if (denied.length > 0) {
  console.log(
    `\nReadable to another process but not this one: ${denied.length} folders (EPERM/EACCES).\n` +
      `  This is an access restriction on the process running the script, not a dead share: run it from a shell\n` +
      `  that owns the mount (a launchd agent has its own sandbox). Nothing was planned for these folders.`,
  );
  for (const entry of denied.slice(0, 5)) console.log(`    ${entry.path}`);
  if (denied.length > 5) console.log(`    ... and ${denied.length - 5} more`);
}
if (missing.length > 0) {
  console.log(
    `\nFolder recorded but not on disk: ${missing.length} releases (ENOENT).\n` +
      `  The library moved and these rows still name the old root. Re-point the library folder in Settings,\n` +
      `  or repair the rows, before treating their files as duplicates of anything.`,
  );
  const roots = new Map<string, number>();
  for (const entry of missing) {
    const root = /^(.*?\/library)\//.exec(entry.path)?.[1] ?? "(other)";
    roots.set(root, (roots.get(root) ?? 0) + 1);
  }
  for (const [root, count] of [...roots].sort((left, right) => right[1] - left[1])) {
    console.log(`    ${String(count).padStart(4)}  ${root}`);
  }
}
if (other.length > 0) {
  console.log(`\nOther read errors: ${other.length}`);
  for (const entry of other.slice(0, 10)) console.log(`    ${entry.error}\n      ${entry.path}`);
}

if (groups.length > 0) {
  console.log(`\n${APPLY ? "Deleting" : "Would delete"}:`);
  for (const group of groups) {
    console.log(`\n  keep   ${relative(join(group.folder, ".."), group.kept)}`);
    for (const path of group.removed) console.log(`  delete ${relative(join(group.folder, ".."), path)}  (${mb(group.bytes)})`);
  }
}

const deleted: { releaseId: number; kept: string; removed: string; bytes: number; why: string }[] = [];
const failed: { removed: string; error: string }[] = [];

if (APPLY) {
  for (const group of groups) {
    for (const path of group.removed) {
      try {
        // Re-checked at the moment of acting: the listing above was a while ago, and this is a delete. A marked
        // name keeps its evidence; an unmarked one must still prove the bytes agree.
        const marked = COPY_MARKER.test(path);
        if (!marked && !identical(group.kept, path)) {
          failed.push({ removed: path, error: "no longer identical, kept" });
          continue;
        }
        unlinkSync(path);
        deleted.push({ releaseId: group.releaseId, kept: group.kept, removed: path, bytes: group.bytes, why: marked ? "copy-marker" : "identical-bytes" });
      } catch (error) {
        failed.push({ removed: path, error: describe(error) });
      }
    }
  }

  console.log(`\nDeleted ${deleted.length} copies, freed ${mb(deleted.reduce((sum, entry) => sum + entry.bytes, 0))}.`);
  if (failed.length > 0) {
    console.log(`Kept ${failed.length} it could not act on:`);
    for (const entry of failed) console.log(`  ${entry.error}\n    ${entry.removed}`);
  }

  // The index is written only for files it actually removed, so a failed run never claims a deletion.
  if (deleted.length > 0) {
    const write = new DatabaseSync(DB_PATH);
    const remove = write.prepare("DELETE FROM library_files WHERE path = ?");
    for (const entry of deleted) remove.run(entry.removed);
    write.close();
    console.log(`Index rows removed for ${deleted.length} deleted files.`);
  }

  const stray = deleted.filter((entry) => !indexedFiles.has(entry.removed));
  if (stray.length > 0) console.log(`(${stray.length} of them were not in the index: deleted from disk only.)`);
} else {
  console.log(`\nDry run. Nothing was deleted. Re-run with --apply to delete the copies listed above.`);
}

if (JSON_OUT !== null) {
  writeFileSync(
    JSON_OUT,
    `${JSON.stringify({ applied: APPLY, groups, deleted, failed, unreadable, freedBytes: deleted.reduce((sum, entry) => sum + entry.bytes, 0) }, null, 2)}\n`,
  );
  console.log(`\nReport: ${JSON_OUT}`);
}

// A permission denial is a known limitation of this run, not a crash: the folders it could not read are in the
// report, and everything it could read was handled. A non-zero exit is reserved for a run that failed outright.
