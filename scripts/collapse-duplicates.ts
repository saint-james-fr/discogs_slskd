#!/usr/bin/env node
/**
 * Collapse duplicate copies in the library, in a shell that can read the share.
 *
 * This is a thin wrapper over `cleanupLibrary` on purpose: the rules about what counts as a duplicate live in one
 * place (src/library/cleanup.ts), so the script cannot drift from what the app does. That module also keeps the
 * index consistent — a deleted copy's row goes, and the survivor is recorded, which is what the earlier
 * script-only version got wrong.
 *
 * The app is not the judge of whether the library is reachable: a permission denial here (EPERM/EACCES) is
 * reported and the affected folder is skipped, never retried, never a reason to touch the mount. Run this from
 * your own terminal, which is the process that owns the SMB mount's access.
 *
 * Dry run unless --apply. Deletes only in --apply, and only copies the plan is sure about:
 *   - a name carrying a " (N)" marker (the app's own record that it filed the track twice),
 *   - a byte-identical file under another name,
 *   - a lossy file (mp3/m4a) of a track the folder also holds losslessly.
 *
 * Usage:
 *   node scripts/collapse-duplicates.ts            # preview
 *   node scripts/collapse-duplicates.ts --apply    # delete
 *   node scripts/collapse-duplicates.ts --reasons=lossy-copy,same-length   # narrow the rules
 *   node scripts/collapse-duplicates.ts --json=out.json
 */
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";

import { cleanupLibrary, readReleaseFolders, type CopyReason } from "../src/library/cleanup.ts";

const APPLY = process.argv.includes("--apply");
// The full panel of signals, always on. Each one independently says the two files hold the same track:
//   copy-marker     the app itself recorded that it filed the track twice,
//   identical-bytes the two files are byte-for-byte equal (checked again just before the delete),
//   lossy-copy      a lossy format beside a lossless copy of the same track,
//   same-length     two FLACs whose durations agree (read from the header; a different take differs by seconds),
//   rerip           two lossless files whose sizes agree within 1% (the weakest: a proxy, listed last).
// `--reasons=a,b` narrows the set when you want a narrower run.
const REASONS_FLAG = process.argv.find((arg) => arg.startsWith("--reasons="));
const REASONS: readonly CopyReason[] | undefined =
  REASONS_FLAG === undefined
    ? undefined
    : (REASONS_FLAG.slice("--reasons=".length).split(",").map((part) => part.trim()) as CopyReason[]);
const JSON_FLAG = process.argv.find((arg) => arg.startsWith("--json="));
const JSON_OUT = JSON_FLAG?.slice("--json=".length) ?? null;
// Repeatable: --folder="/abs/path/Album" scopes the run to those folders only (seconds, not minutes).
const FOLDERS = process.argv
  .filter((arg) => arg.startsWith("--folder="))
  .map((arg) => arg.slice("--folder=".length))
  .filter((path) => path !== "");
const DB_PATH = process.env.DB_PATH ?? process.argv.find((arg) => /\.db$/.test(arg)) ?? "./data/app.db";

const db = new DatabaseSync(DB_PATH, { readOnly: !APPLY });
const libraryDir = (
  db.prepare("SELECT value FROM settings WHERE key = 'library_dir'").get() as { value: string } | undefined
)?.value;
if (libraryDir === undefined || libraryDir.trim() === "") {
  console.error("No library folder is configured (settings.library_dir is empty).");
  process.exit(1);
}

const releases = readReleaseFolders(db);
console.error(`${APPLY ? "Apply" : "Dry run"}: scanning library folders in ${libraryDir}`);
let lastProgressAt = 0;
const report = await cleanupLibrary(db, libraryDir, {
  apply: APPLY,
  ...(REASONS === undefined ? {} : { reasons: REASONS }),
  ...(FOLDERS.length === 0 ? {} : { folders: FOLDERS }),
  onProgress: (folder, index, total) => {
    const now = Date.now();
    if (folder === null) {
      console.error(`Scanned ${total} folders.${APPLY ? " Applying cleanup plan..." : ""}`);
    } else if (index === 0 || now - lastProgressAt >= 1000) {
      console.error(`[scan ${index + 1}/${total}] ${folder}`);
      lastProgressAt = now;
    }
  },
});

const denied = report.unreadable.filter((entry) => /^E(ACCES|PERM):/.test(`${entry.code}:`));
const missing = report.unreadable.filter((entry) => /^ENOENT:/.test(`${entry.code}:`));
const other = report.unreadable.filter((entry) => !denied.includes(entry) && !missing.includes(entry));

console.log(`database: ${DB_PATH}`);
console.log(`library:  ${libraryDir}`);
console.log(`release folders: ${releases.length} | not listable: ${report.unreadable.length}`);
console.log(`${report.collapsed.length} copies ${APPLY ? "deleted" : "to delete"}`);

if (denied.length > 0) {
  console.log(
    `\nReadable to another process but not this one: ${denied.length} folders (EPERM/EACCES).\n` +
      "  An access restriction on the process running the script, not a dead share. Run it from a shell that owns\n" +
      "  the mount. Nothing was planned for these folders.",
  );
  for (const entry of denied.slice(0, 5)) console.log(`    ${entry.path}`);
  if (denied.length > 5) console.log(`    ... and ${denied.length - 5} more`);
}
if (missing.length > 0) {
  console.log(`\nFolder recorded but not on disk: ${missing.length} releases (ENOENT). Re-point the library in Settings.`);
  for (const entry of missing.slice(0, 5)) console.log(`    ${entry.path}`);
}
if (other.length > 0) {
  console.log(`\nOther read errors: ${other.length}`);
  for (const entry of other.slice(0, 10)) console.log(`    ${entry.code}: ${entry.path}`);
}

if (report.collapsed.length > 0) {
  console.log(`\n${APPLY ? "Deleted" : "Would delete"}:`);
  for (const entry of report.collapsed) {
    console.log(`\n  keep   ${entry.kept.replace(`${libraryDir}/`, "")}`);
    console.log(`  delete ${entry.removed.replace(`${libraryDir}/`, "")}  (${entry.why})`);
  }
}

// A folder with far more files than the index knows is a second copy of the album under other names. The names
// genuinely differ, so nothing here pairs them; this is the list to look at by hand.
if (report.extraCopies.length > 0) {
  console.log(`\nSeveral copies of the whole album, under different names: ${report.extraCopies.length} folders.`);
  console.log("  Not touched: which set to keep is your call.\n");
  for (const entry of report.extraCopies) {
    console.log(`  ${entry.folder.replace(`${libraryDir}/`, "")}`);
    console.log(`    ${entry.onDisk} files on disk, ${entry.indexed} known, ${entry.untracked} untracked`);
    for (const name of entry.samples) console.log(`      e.g. ${name}`);
  }

  // At the very end, one full path per line: a terminal turns a line that is only a path into a link, so each
  // folder can be opened straight from the output.
  console.log(`\nOpen them (one full path per line):`);
  for (const entry of report.extraCopies) console.log(entry.folder);
}

if (!APPLY) {
  console.log("\nDry run. Nothing was deleted. Re-run with --apply to delete the copies listed above.");
}

if (JSON_OUT !== null) {
  writeFileSync(JSON_OUT, `${JSON.stringify({ applied: APPLY, ...report }, null, 2)}\n`);
  console.log(`\nReport: ${JSON_OUT}`);
}
db.close();
