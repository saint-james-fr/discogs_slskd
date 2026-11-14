import type { DatabaseSync } from "node:sqlite";

import { backfillFailureReasons } from "../releases/failure-reason.ts";
import { DEFAULT_TIER_ORDER, MP3_GOOD_KBPS } from "../search/audio.ts";
import { checkCandidate } from "../search/transcode-check.ts";
import { readSetting, writeSetting } from "../settings/store.ts";
import { withTransaction } from "./transaction.ts";

const LEGACY_DEFAULT_TIER_ORDER = "flac,wav,alac,mp3_320,mp3_low,other";

export const RELEASE_STATUS = {
  not_searched: "not_searched",
  search_queued: "search_queued",
  searching: "searching",
  candidates_found: "candidates_found",
  queued: "queued",
  downloading: "downloading",
  downloaded: "downloaded",
  no_good_match: "no_good_match",
  failed: "failed",
} as const;

export type ReleaseStatus = (typeof RELEASE_STATUS)[keyof typeof RELEASE_STATUS];

export const DOWNLOAD_STATE = {
  queued: "queued",
  downloading: "downloading",
  completed: "completed",
  failed: "failed",
  // Replaced by another source for the same track (a hedge that lost, or a failure a live sibling covers). Not a failure.
  superseded: "superseded",
} as const;

export type DownloadState = (typeof DOWNLOAD_STATE)[keyof typeof DOWNLOAD_STATE];

// Adds a column to an existing table. SQLite has no ADD COLUMN IF NOT EXISTS.
const addColumnIfMissing = (db: DatabaseSync, table: string, column: string, definition: string): void => {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some((existing) => existing.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
};

export const createSchema = (db: DatabaseSync): void => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      file_sha256 TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      records_total INTEGER NOT NULL,
      duplicate_rows INTEGER NOT NULL,
      records_new INTEGER NOT NULL,
      records_updated INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS releases (
      release_id INTEGER PRIMARY KEY,
      catalog_number TEXT NOT NULL,
      artist TEXT NOT NULL,
      artist_normalized TEXT NOT NULL,
      title TEXT NOT NULL,
      label TEXT,
      format TEXT,
      released_year INTEGER,
      rating INTEGER,
      collection_folder TEXT,
      date_added TEXT,
      media_condition TEXT,
      sleeve_condition TEXT,
      collection_notes TEXT,
      status TEXT NOT NULL,
      status_message TEXT,
      library_path TEXT,
      last_seen_import_id INTEGER REFERENCES imports(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS releases_status_idx ON releases(status);

    -- Files this app moved into a library folder. A release can hold files from more than one source.
    CREATE TABLE IF NOT EXISTS library_files (
      path TEXT PRIMARY KEY,
      release_id INTEGER NOT NULL REFERENCES releases(release_id)
    );
    CREATE INDEX IF NOT EXISTS library_files_release_idx ON library_files(release_id);

    CREATE TABLE IF NOT EXISTS searches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      release_id INTEGER NOT NULL REFERENCES releases(release_id),
      slskd_search_id TEXT NOT NULL,
      query TEXT NOT NULL,
      state TEXT NOT NULL,
      response_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS searches_release_idx ON searches(release_id);

    CREATE TABLE IF NOT EXISTS candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      search_id INTEGER NOT NULL REFERENCES searches(id),
      release_id INTEGER NOT NULL REFERENCES releases(release_id),
      peer_username TEXT NOT NULL,
      directory TEXT NOT NULL,
      file_count INTEGER NOT NULL,
      total_bytes INTEGER NOT NULL,
      quality_tier TEXT NOT NULL,
      upload_speed INTEGER,
      free_upload_slots INTEGER,
      queue_length INTEGER,
      score REAL NOT NULL,
      match_strength TEXT NOT NULL,
      is_chosen INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS candidates_release_idx ON candidates(release_id);

    CREATE TABLE IF NOT EXISTS candidate_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      candidate_id INTEGER NOT NULL REFERENCES candidates(id),
      remote_filename TEXT NOT NULL,
      size INTEGER NOT NULL,
      extension TEXT NOT NULL,
      bit_rate INTEGER,
      bit_depth INTEGER,
      sample_rate INTEGER,
      length INTEGER,
      is_locked INTEGER NOT NULL DEFAULT 0
    );
    -- Every read of a candidate's files, and the startup check refresh, filters on this column. Without it each
    -- lookup scans all 45k rows and a full collection takes 20 s to boot.
    CREATE INDEX IF NOT EXISTS candidate_files_candidate_idx ON candidate_files(candidate_id);

    CREATE TABLE IF NOT EXISTS downloads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      release_id INTEGER NOT NULL REFERENCES releases(release_id),
      candidate_file_id INTEGER NOT NULL REFERENCES candidate_files(id),
      transfer_id TEXT,
      state TEXT NOT NULL,
      local_path TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS downloads_release_idx ON downloads(release_id);
    CREATE INDEX IF NOT EXISTS downloads_candidate_file_idx ON downloads(candidate_file_id);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- A queued file given up for its queue wait. Stalls are not recorded. Peers with recent expiries rank lower.
    -- Plain ids, not foreign keys: this is history the app keeps even when the release or download row goes.
    CREATE TABLE IF NOT EXISTS peer_queue_expiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      release_id INTEGER NOT NULL,
      download_id INTEGER NOT NULL,
      expired_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS peer_queue_expiries_user_idx ON peer_queue_expiries(username, expired_at);

    CREATE TABLE IF NOT EXISTS batches (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      total INTEGER NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      finished_at TEXT
    );

    -- The releases each batch was given, with the query typed for a manual search. A restart resumes them from here.
    CREATE TABLE IF NOT EXISTS batch_releases (
      batch_id TEXT NOT NULL REFERENCES batches(id),
      release_id INTEGER NOT NULL REFERENCES releases(release_id),
      query TEXT,
      prior_status TEXT,
      PRIMARY KEY (batch_id, release_id)
    );

    -- What the app did and why: searches, queueing, downloads, library moves. Read by the Monitor view.
    -- Kept to 5,000 rows or 7 days; see KEEP_ENTRIES in src/monitor/activity-log.ts.
    CREATE TABLE IF NOT EXISTS activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      level TEXT NOT NULL,
      scope TEXT NOT NULL,
      release_id INTEGER,
      message TEXT NOT NULL,
      -- A stack trace or extra context for an error. Null for ordinary lines, so the common row stays small.
      detail TEXT
    );

    -- The live-change stream, formerly a Redis stream (XADD/XREAD). One row per emitChange; a browser that
    -- reconnects replays the rows above the last id it saw, and gets a resync when it has fallen off the end.
    -- Bounded by a trim every 100 inserts, not on every insert: the DELETE costs far more than the INSERT.
    CREATE TABLE IF NOT EXISTS live_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      change TEXT NOT NULL
    );

    -- Whether a file carries album art, keyed by the file's own size and mtime so any rewrite invalidates it. A
    -- probe is an ffmpeg spawn plus a full read on the volume (~300 ms on a NAS); the answer never changes unless
    -- the bytes do, and a whole-library pass asks the same 6,000 questions every time. Not tied to releases: the
    -- file is the thing that holds the art.
    CREATE TABLE IF NOT EXISTS file_art_cache (
      path TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      mtime_ms INTEGER NOT NULL,
      has_art INTEGER NOT NULL
    );

    -- Per-download progress, formerly Redis hashes. Survives a restart, so a reload keeps showing progress.
    -- ON DELETE CASCADE: removing a download row must not leave a sample nobody can expire.
    CREATE TABLE IF NOT EXISTS download_telemetry (
      download_id INTEGER PRIMARY KEY REFERENCES downloads(id) ON DELETE CASCADE,
      batch_id TEXT NOT NULL,
      bytes_transferred INTEGER,
      percent_complete REAL,
      speed_bps REAL,
      progress_sampled_at TEXT,
      slskd_state TEXT,
      progress_changed_at TEXT,
      updated_at TEXT NOT NULL
    );

    -- Peers skipped as offline, formerly a Redis set plus a hash each. accrued_ms only advances while the app runs,
    -- so an outage never counts as offline time.
    CREATE TABLE IF NOT EXISTS peer_skips (
      username TEXT PRIMARY KEY,
      accrued_ms INTEGER NOT NULL,
      window_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bulk_jobs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      state TEXT NOT NULL,
      total INTEGER NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      source TEXT,
      allow_below_floor INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS bulk_job_releases (
      job_id TEXT NOT NULL REFERENCES bulk_jobs(id),
      release_id INTEGER NOT NULL,
      state TEXT NOT NULL,
      message TEXT,
      PRIMARY KEY (job_id, release_id)
    );

    CREATE INDEX IF NOT EXISTS bulk_job_releases_release_idx ON bulk_job_releases(release_id);
  `);

  // Columns added after the first schema. Older databases get them here.
  addColumnIfMissing(db, "searches", "batch_id", "TEXT");
  // Errors carry a stack; existing installs get the column without a table rebuild.
  addColumnIfMissing(db, "activity_log", "detail", "TEXT");
  // "release" or "track". A manual search can aim at one track, and a restart must resume it the same way.
  addColumnIfMissing(db, "batch_releases", "mode", "TEXT");
  // The status a release had before this batch queued it. Cancelling a queued batch puts it back, so a re-hunt
  // of no_good_match rows returns them to no_good_match rather than erasing the fact they were ever searched.
  addColumnIfMissing(db, "batch_releases", "prior_status", "TEXT");
  addColumnIfMissing(db, "downloads", "slskd_batch_id", "TEXT");
  addColumnIfMissing(db, "downloads", "staging_dir", "TEXT");
  addColumnIfMissing(db, "downloads", "error_message", "TEXT");
  // Progress used to be written here by each poll. It now lives in Redis (download:<id>, see telemetry-store.ts).
  // These columns stay so existing databases keep their columns; nothing writes them anymore.
  addColumnIfMissing(db, "downloads", "bytes_transferred", "INTEGER");
  addColumnIfMissing(db, "downloads", "percent_complete", "REAL");
  addColumnIfMissing(db, "downloads", "speed_bps", "REAL");
  addColumnIfMissing(db, "downloads", "progress_sampled_at", "TEXT");
  // Legacy, like the progress columns above: slskd's state is kept in Redis now.
  addColumnIfMissing(db, "downloads", "slskd_state", "TEXT");
  // Set when a download from this candidate failed for any reason. The release never uses that peer again.
  addColumnIfMissing(db, "candidates", "rejected_at", "TEXT");
  // Size against claimed quality, from the search. Null on candidates found before the check existed.
  addColumnIfMissing(db, "candidates", "check_verdict", "TEXT");
  addColumnIfMissing(db, "candidates", "check_checked_files", "INTEGER");
  addColumnIfMissing(db, "candidates", "check_suspect_files", "INTEGER");
  // Legacy: the stall clock lives in Redis now.
  addColumnIfMissing(db, "downloads", "progress_changed_at", "TEXT");
  // The primary download a hedge row is racing. Null on ordinary rows. Deleting the primary keeps the hedge row.
  addColumnIfMissing(db, "downloads", "hedge_of", "INTEGER REFERENCES downloads(id) ON DELETE SET NULL");
  // Discogs metadata, written by the enrichment pass (src/discogs/enrich-releases.ts) and by the sync.
  // Genres and styles are JSON arrays: the API sends arrays, and json_each reads them back for facet counts and filters.
  addColumnIfMissing(db, "releases", "genres", "TEXT");
  addColumnIfMissing(db, "releases", "styles", "TEXT");
  addColumnIfMissing(db, "releases", "cover_url", "TEXT");
  addColumnIfMissing(db, "releases", "thumb_url", "TEXT");
  // Kept for a future per-release pass: the collection endpoint does not return country (see the plan, KTD10).
  addColumnIfMissing(db, "releases", "country", "TEXT");
  addColumnIfMissing(db, "releases", "discogs_synced_at", "TEXT");
  // When auto-retry last attempted this release. Null until the timer first touches it (see auto-retry-settings.ts).
  addColumnIfMissing(db, "releases", "auto_retried_at", "TEXT");
  // Consecutive automatic attempts since the release last left the failed status. Backoff and the cap read it.
  addColumnIfMissing(db, "releases", "auto_retry_count", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "releases", "escalation_pending", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "releases", "escalation_at", "TEXT");
  addColumnIfMissing(db, "releases", "failure_reason", "TEXT");
  // The Discogs tracklist as a JSON array. Fetched on demand by the resolution modal, never by the sync:
  // the collection endpoint does not carry it, and one call per release is worth it only when a choice is open.
  addColumnIfMissing(db, "releases", "tracklist", "TEXT");
  addColumnIfMissing(db, "releases", "partial_mix_at", "TEXT");
  // 1 while the batch being queued is a second source for a release already in the library. Its files are filed
  // under numbered names next to the first copy, which is what the user asked for. Cleared once the batch settles.
  addColumnIfMissing(db, "releases", "adding_second_source", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "releases", "incomplete_album_dismissed_at", "TEXT");
  addColumnIfMissing(db, "releases", "partial_mix_wanted_positions", "TEXT");
  // 1 for every release the collection holds. A manual search that is not in the collection gets a row of its own
  // so its candidates and downloads have somewhere to live, but 0 here keeps it out of the library: not in the
  // Collection list, the counts, the filters or "search all matching". The sync sets it back to 1 if the record is
  // ever added to the Discogs collection.
  addColumnIfMissing(db, "releases", "in_collection", "INTEGER NOT NULL DEFAULT 1");
  // When files last landed in the library folder (successful settle), not Discogs date_added.
  addColumnIfMissing(db, "releases", "in_library_at", "TEXT");
  // The wantlist entry's date_added, or NULL. A release is owned (in_collection = 1) and/or wanted (this is set);
  // the two are independent, and a pure want is in_collection = 0 with this set. Collection counts keep reading
  // in_collection = 1, so a want can never be counted as a record the user owns. A want that leaves Discogs has
  // this cleared rather than its row deleted: the row may still hold candidates or files.
  addColumnIfMissing(db, "releases", "wantlist_added_at", "TEXT");
  db.exec(
    `UPDATE releases SET in_library_at = updated_at WHERE status = 'downloaded' AND in_library_at IS NULL`,
  );
  // Library list, auto hunt, inbox counts, and bulk actions all filter in_collection + status; sort walks artist/title.
  db.exec(`
    CREATE INDEX IF NOT EXISTS releases_in_collection_status_idx ON releases(in_collection, status);
    CREATE INDEX IF NOT EXISTS releases_in_collection_sort_idx
      ON releases(in_collection, artist_normalized COLLATE NOCASE, title COLLATE NOCASE, release_id);
  `);
  db.exec(
    `CREATE INDEX IF NOT EXISTS searches_release_id_max_idx ON searches(release_id, id)`,
  );
  // The wantlist scope and the wantlist size read filter on this column; the partial index keeps the cost off
  // the 45k-row table for the rows that are not wants.
  db.exec(
    `CREATE INDEX IF NOT EXISTS releases_wantlist_idx
       ON releases(wantlist_added_at) WHERE wantlist_added_at IS NOT NULL`,
  );
  dedupePeerQueueExpiries(db);
  migrateDefaultTierOrder(db);
};

const CHECK_PROGRESS_EVERY = 100;

// Heavy passes: run after listen so /api/health is fast on large libraries (see server.ts).
export const runDeferredSchemaRepairs = async (
  db: DatabaseSync,
  onProgress?: (message: string) => void,
): Promise<void> => {
  onProgress?.("Updating MP3 tiers…");
  refreshMp3Tiers(db);
  await refreshCandidateChecks(db, onProgress);
  onProgress?.("Applying failure labels…");
  backfillFailureReasons(db);
};

// Sync entry for tests and createSchema-adjacent callers.
export const runDeferredSchemaRepairsSync = (db: DatabaseSync): void => {
  refreshMp3Tiers(db);
  refreshCandidateChecksSync(db);
  backfillFailureReasons(db);
};

// Candidates stored before MP3_GOOD_KBPS existed were filed by a 320-only rule, so a VBR V0 folder sits at mp3_low and
// a 320 floor refuses to send it unattended. The tier comes from the files (dominantTier), so recompute it at startup
// rather than asking for a new search. Only the mp3_low direction can be wrong: the old rule never said mp3_320 unless
// a file really held 320, so a row already there stays. Same majority as dominantTier, ties going to the better tier.
const refreshMp3Tiers = (db: DatabaseSync): void => {
  db.prepare(
    `UPDATE candidates SET quality_tier = 'mp3_320'
     WHERE quality_tier = 'mp3_low'
       AND (
         SELECT SUM(CASE WHEN f.bit_rate >= ? THEN 1 ELSE 0 END) >= SUM(CASE WHEN f.bit_rate < ? THEN 1 ELSE 0 END)
         FROM candidate_files f
         WHERE f.candidate_id = candidates.id AND f.extension = 'mp3' AND f.bit_rate IS NOT NULL
       )`,
  ).run(MP3_GOOD_KBPS, MP3_GOOD_KBPS);
};

// Older databases recorded one expiry row per poll for the same download. Keep the first row and enforce one per file.
const dedupePeerQueueExpiries = (db: DatabaseSync): void => {
  const indexed = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'peer_queue_expiries_download_idx'")
    .get();
  if (indexed !== undefined) return;
  db.exec(`
    DELETE FROM peer_queue_expiries
    WHERE id NOT IN (SELECT MIN(id) FROM peer_queue_expiries GROUP BY download_id)
  `);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS peer_queue_expiries_download_idx ON peer_queue_expiries(download_id)`);
};

// WAV-before-FLAC default: only rewrite the row when it still matches the old factory order.
const migrateDefaultTierOrder = (db: DatabaseSync): void => {
  const stored = readSetting(db, "tier_order");
  if (stored === LEGACY_DEFAULT_TIER_ORDER) {
    writeSetting(db, "tier_order", DEFAULT_TIER_ORDER.join(","));
  }
};

type CheckFileRow = {
  extension: string;
  size: number;
  length: number | null;
  bit_rate: number | null;
  bit_depth: number | null;
  sample_rate: number | null;
};

// A verdict is derived from stored file fields only. Recomputing all of them at startup means a change to the rules reaches
// candidates found earlier, without a new search. Candidates found before the check existed get their first verdict here.
const refreshCandidateChecksSync = (db: DatabaseSync): void => {
  const candidates = db.prepare("SELECT id FROM candidates").all() as { id: number }[];
  if (candidates.length === 0) return;

  const filesOf = db.prepare(
    "SELECT extension, size, length, bit_rate, bit_depth, sample_rate FROM candidate_files WHERE candidate_id = ?",
  );
  const update = db.prepare(
    "UPDATE candidates SET check_verdict = ?, check_checked_files = ?, check_suspect_files = ? WHERE id = ?",
  );
  withTransaction(db, () => {
    for (const { id } of candidates) {
      const files = (filesOf.all(id) as CheckFileRow[]).map((row) => ({
        extension: row.extension,
        size: row.size,
        length: row.length,
        bitRate: row.bit_rate,
        bitDepth: row.bit_depth,
        sampleRate: row.sample_rate,
      }));
      const check = checkCandidate(files);
      update.run(check.verdict, check.checkedFiles, check.suspectFiles, id);
    }
  });
};

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const refreshCandidateChecks = async (
  db: DatabaseSync,
  onProgress?: (message: string) => void,
): Promise<void> => {
  const candidates = db.prepare("SELECT id FROM candidates").all() as { id: number }[];
  if (candidates.length === 0) return;
  const total = candidates.length;

  const filesOf = db.prepare(
    "SELECT extension, size, length, bit_rate, bit_depth, sample_rate FROM candidate_files WHERE candidate_id = ?",
  );
  const update = db.prepare(
    "UPDATE candidates SET check_verdict = ?, check_checked_files = ?, check_suspect_files = ? WHERE id = ?",
  );

  // The count is not reported: the whole pass runs in well under a second, so the splash only ever caught a stale
  // fraction of it and looked hung. The total is what the user needs.
  onProgress?.(`Checking ${total.toLocaleString()} items…`);
  for (let index = 0; index < candidates.length; index += 1) {
    const { id } = candidates[index]!;
    const files = (filesOf.all(id) as CheckFileRow[]).map((row) => ({
      extension: row.extension,
      size: row.size,
      length: row.length,
      bitRate: row.bit_rate,
      bitDepth: row.bit_depth,
      sampleRate: row.sample_rate,
    }));
    const check = checkCandidate(files);
    update.run(check.verdict, check.checkedFiles, check.suspectFiles, id);
    // Yield inside the batch so a large library does not hold the event loop for the whole pass.
    if ((index + 1) % CHECK_PROGRESS_EVERY === 0) await yieldToEventLoop();
  }
};
