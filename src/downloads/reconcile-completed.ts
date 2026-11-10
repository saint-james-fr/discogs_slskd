import { existsSync } from "node:fs";
import { join } from "node:path";

import { DOWNLOAD_STATE } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { looseTrackKeyOf } from "../search/track-key.ts";
import type { DownloadDeps } from "./deps.ts";
import { clearMissingFile, missingFileShouldFail, PHANTOM_DISK_FAILURE } from "./missing-file-debounce.ts";
import { artistOf } from "./switch-candidate.ts";

type CompletedRow = {
  id: number;
  staging_dir: string | null;
  local_path: string | null;
  remote_filename: string;
};

const baseNameOf = (remoteFilename: string): string => remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;

type SourceRow = Pick<CompletedRow, "staging_dir" | "local_path" | "remote_filename">;

const filedInLibrary = (deps: DownloadDeps, releaseId: number, remoteFilename: string): boolean => {
  const want = baseNameOf(remoteFilename);
  const files = deps.db
    .prepare("SELECT path FROM library_files WHERE release_id = ?")
    .all(releaseId) as { path: string }[];
  // Basename match is enough: library_files is the durable index of what finalize wrote.
  // Re-statting those paths every poll on a remote volume freezes the API for seconds.
  return files.some((file) => (file.path.split(/[\\/]/).pop() ?? file.path) === want);
};

// Staging or local_path on disk, or a library_files row for this track, counts as ready.
export const rowSourceReady = (deps: DownloadDeps, releaseId: number, row: SourceRow): boolean => {
  if (filedInLibrary(deps, releaseId, row.remote_filename)) return true;
  if (row.local_path !== null && existsSync(row.local_path)) return true;
  if (row.staging_dir !== null) {
    if (existsSync(join(deps.downloadsDir, row.staging_dir, baseNameOf(row.remote_filename)))) return true;
  }
  return false;
};

// Duplicate completed rows (hedging, failover, re-queue) share a track. Keep one copy that is still on disk;
// drop the rest. Rows with no on-disk copy and no sibling that has one become failed so retry can fetch again.
export const reconcileCompletedCopies = (deps: DownloadDeps, releaseId: number): number => {
  const { db } = deps;
  const artist = artistOf(db, releaseId);
  const rows = db
    .prepare(
      `SELECT d.id, d.staging_dir, d.local_path, cf.remote_filename
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.release_id = ? AND d.state = 'completed'
       ORDER BY d.id`,
    )
    .all(releaseId) as CompletedRow[];
  if (rows.length === 0) return 0;

  const byTrack = new Map<string, CompletedRow[]>();
  for (const row of rows) {
    const loose = looseTrackKeyOf(row.remote_filename, artist);
    const bucket = loose === "" ? `__id:${row.id}` : loose;
    const group = byTrack.get(bucket) ?? [];
    group.push(row);
    byTrack.set(bucket, group);
  }

  const now = new Date().toISOString();
  const supersede = db.prepare("UPDATE downloads SET state = ?, error_message = NULL, updated_at = ? WHERE id = ?");
  const fail = db.prepare("UPDATE downloads SET state = ?, error_message = ?, updated_at = ? WHERE id = ?");
  let changes = 0;

  for (const group of byTrack.values()) {
    const ready = group.filter((row) => rowSourceReady(deps, releaseId, row));
    if (ready.length > 0) {
      for (const row of group) clearMissingFile(row.id);
      const keeper = ready.reduce((left, right) => (left.id < right.id ? left : right));
      for (const row of group) {
        if (row.id === keeper.id) continue;
        supersede.run(DOWNLOAD_STATE.superseded, now, row.id);
        changes += 1;
      }
      continue;
    }

    for (const row of group) {
      // Give a network volume a few polls to show the file before declaring it lost.
      if (!missingFileShouldFail(row.id)) continue;
      fail.run(DOWNLOAD_STATE.failed, `${PHANTOM_DISK_FAILURE}. Retry.`, now, row.id);
      changes += 1;
    }
  }

  if (changes > 0) emitChange({ kind: "release", releaseId });
  return changes;
};

// Finished library rows stay `downloaded` with completed downloads forever. Polling them every few seconds
// re-stats every library path; on a remote volume that is multi-second event-loop death. Only unsettled
// releases still need reconcile (dupes, missing staging, library_move retries).
export const coverCompletedRows = (deps: DownloadDeps): number[] => {
  const releaseIds = deps.db
    .prepare(
      `SELECT DISTINCT d.release_id
       FROM downloads d
       JOIN releases r ON r.release_id = d.release_id
       WHERE d.state = 'completed' AND r.status != 'downloaded'`,
    )
    .all() as { release_id: number }[];
  const touched: number[] = [];
  for (const { release_id } of releaseIds) {
    if (reconcileCompletedCopies(deps, release_id) > 0) touched.push(release_id);
  }
  return touched;
};
