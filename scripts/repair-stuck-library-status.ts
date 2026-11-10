/**
 * One-shot: releases stuck failed (library_move) while files already live under library_files on disk.
 * Usage: npx tsx scripts/repair-stuck-library-status.ts [path-to-app.db]
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { settleRelease } from "../src/downloads/settle-release.ts";
import { FAILURE_REASON } from "../src/releases/failure-reason.ts";
import { RELEASE_STATUS } from "../src/db/schema.ts";

const defaultDb = join(homedir(), "Library/Application Support/darksoulseek", "app.db");
const dbPath = process.argv[2] ?? defaultDb;

const db = new DatabaseSync(dbPath);
const libraryDir =
  (db.prepare("SELECT value FROM settings WHERE key = 'library_dir'").get() as { value: string } | undefined)?.value ??
  "";
const downloadsDir = "/Volumes/storage/darksoulseek/slskd/downloads";

if (libraryDir.trim() === "") {
  console.error("library_dir not set in settings");
  process.exit(1);
}

const deps = {
  db,
  downloadsDir,
  libraryDir,
  client: null as never,
  telemetry: null as never,
};

const releaseIds = (
  db
    .prepare("SELECT release_id FROM releases WHERE status = ? AND failure_reason = ? ORDER BY release_id")
    .all(RELEASE_STATUS.failed, FAILURE_REASON.library_move) as { release_id: number }[]
).map((row) => row.release_id);

let fixed = 0;
let stillFailed = 0;
for (const releaseId of releaseIds) {
  const before = db
    .prepare("SELECT status FROM releases WHERE release_id = ?")
    .get(releaseId) as { status: string };
  settleRelease(deps, releaseId);
  const after = db
    .prepare("SELECT status FROM releases WHERE release_id = ?")
    .get(releaseId) as { status: string };
  if (after.status === RELEASE_STATUS.downloaded) fixed += 1;
  else if (before.status === RELEASE_STATUS.failed) stillFailed += 1;
}

console.log({ dbPath, attempted: releaseIds.length, fixed, stillFailed, libraryDir, downloadsDirExists: existsSync(downloadsDir) });
