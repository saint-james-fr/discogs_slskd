import { join } from "node:path";

import { DOWNLOAD_STATE } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { libraryStemOf, looseTrackKeyOf } from "../search/track-key.ts";
import { defaultPathExists, type PathExists } from "./disk-guard.ts";
import type { DownloadDeps } from "./deps.ts";
import { clearMissingFile, missingFileShouldFail, PHANTOM_DISK_FAILURE } from "./missing-file-debounce.ts";
import { artistOf } from "./switch-candidate.ts";

type CompletedRow = {
  id: number;
  staging_dir: string | null;
  local_path: string | null;
  remote_filename: string;
  size: number;
};

const baseNameOf = (remoteFilename: string): string => remoteFilename.split(/[\\/]/).pop() ?? remoteFilename;

type SourceRow = Pick<CompletedRow, "staging_dir" | "local_path" | "remote_filename" | "size">;

// Files holding a track of this release, from the library index and from the local paths of its own rows. The names
// differ between attempts ("01. X.flac" from one peer, "01 X (2).flac" from the next), so the comparison is by
// track and not by basename: a basename-only check called both copies filed and kept them.
type FiledFile = { path: string; bytes: number | null; extension: string };

const extensionOf = (path: string): string => {
  const index = path.lastIndexOf(".");
  return index < 0 ? "" : path.slice(index).toLowerCase();
};

const filedFiles = (deps: DownloadDeps, releaseId: number): FiledFile[] => {
  const byPath = new Map<string, FiledFile>();
  for (const row of deps.db
    .prepare("SELECT path FROM library_files WHERE release_id = ?")
    .all(releaseId) as { path: string }[]) {
    byPath.set(row.path, { path: row.path, bytes: null, extension: extensionOf(row.path) });
  }
  for (const row of deps.db
    .prepare(
      `SELECT d.local_path AS path, cf.size AS bytes
       FROM downloads d JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.release_id = ? AND d.local_path IS NOT NULL`,
    )
    .all(releaseId) as { path: string; bytes: number }[]) {
    if (!byPath.has(row.path)) byPath.set(row.path, { path: row.path, bytes: row.bytes, extension: extensionOf(row.path) });
  }
  return [...byPath.values()];
};

// The filed copy this row's download already exists as, if any. Same track (title, so a copy marker or a different
// number style does not hide it) and the same audio: the same extension, or the same size. A track held in another
// format at another size is a second format the user has, not a duplicate of this download. The title, not the loose
// key, because "(2)" folds to the word "2" and a copy marker must not make two copies of one track look different.
const filedTwinOf = (
  deps: DownloadDeps,
  releaseId: number,
  artist: string,
  row: SourceRow,
  filed: readonly FiledFile[],
): string | null => {
  const wanted = libraryStemOf(row.remote_filename, artist);
  if (wanted === "") return null;
  const ownExtension = extensionOf(baseNameOf(row.remote_filename));
  for (const file of filed) {
    if (libraryStemOf(file.path, artist) !== wanted) continue;
    if (file.path === row.local_path) return file.path;
    if (file.extension === ownExtension) return file.path;
    if (file.bytes !== null && file.bytes === row.size) return file.path;
  }
  return null;
};

// The filed copies of a release, read once per pass. `rowSourceReady` asks about one row at a time and may be
// called from a caller that did not read them; reconcile reads them once and passes them to every row.
export type FiledCopies = { artist: string; files: FiledFile[]; releaseId: number };

const filedCopiesOf = (deps: DownloadDeps, releaseId: number): FiledCopies => ({
  releaseId,
  artist: artistOf(deps.db, releaseId),
  files: filedFiles(deps, releaseId),
});

// Staging or local_path on disk, or a filed copy of this track, counts as ready.
// `exists` is the cached check: this runs per file on every poll, and an uncached stat on a wedged SMB share is
// what made a single poll block the whole process. `filed` is optional so a test can answer one row without
// reading the release; reconcile passes the pass-wide copy so a 40-track album does not read the index 40 times.
export const rowSourceReady = (
  deps: DownloadDeps,
  releaseId: number,
  row: SourceRow,
  exists: PathExists = defaultPathExists,
  filed: FiledCopies = filedCopiesOf(deps, releaseId),
): boolean => {
  if (filedTwinOf(deps, filed.releaseId, filed.artist, row, filed.files) !== null) return true;
  if (row.local_path !== null && exists(row.local_path)) return true;
  if (row.staging_dir !== null) {
    if (exists(join(deps.downloadsDir, row.staging_dir, baseNameOf(row.remote_filename)))) return true;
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
      `SELECT d.id, d.staging_dir, d.local_path, cf.remote_filename, cf.size
       FROM downloads d
       JOIN candidate_files cf ON cf.id = d.candidate_file_id
       WHERE d.release_id = ? AND d.state = 'completed'
       ORDER BY d.id`,
    )
    .all(releaseId) as CompletedRow[];
  if (rows.length === 0) return 0;

  const byTrack = new Map<string, CompletedRow[]>();
  for (const row of rows) {
    // Two copies of one track can be named differently ("01 - Title.flac", "01 Title (2).flac"), and the copy
    // marker folds to the word "2", so the grouping key is the title with the marker taken off.
    const key = libraryStemOf(row.remote_filename, artist) || looseTrackKeyOf(row.remote_filename, artist);
    const bucket = key === "" ? `__id:${row.id}` : key;
    const group = byTrack.get(bucket) ?? [];
    group.push(row);
    byTrack.set(bucket, group);
  }

  const now = new Date().toISOString();
  const supersede = db.prepare("UPDATE downloads SET state = ?, error_message = NULL, updated_at = ? WHERE id = ?");
  const fail = db.prepare("UPDATE downloads SET state = ?, error_message = ?, updated_at = ? WHERE id = ?");
  let changes = 0;

  const filed = filedCopiesOf(deps, releaseId);
  for (const group of byTrack.values()) {
    const ready = group.filter((row) => rowSourceReady(deps, releaseId, row, defaultPathExists, filed));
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
