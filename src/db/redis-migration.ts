import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

// One-way move from Redis state to the SQLite tables, for an install that already had Redis running.
//
// The values are best-effort on purpose. Telemetry is re-derivable from slskd on the next poll, and a skip window
// expires on its own, so a failed copy degrades to "progress bars start blank" rather than blocking a download.
// What must not happen is two stores disagreeing for weeks, which is why the marker is written either way.

export const REDIS_MARKER = ".redis-runtime";
export const RUNTIME_SQLITE = "sqlite";

export type RawRedisKeys = {
  // `download:<id>` hashes, as reported by HGETALL.
  telemetry: { downloadId: number; fields: Record<string, string> }[];
  // `peer-skips` members, each with its hash.
  skips: { username: string; fields: Record<string, string> }[];
};

export type MigrationOutcome =
  | { kind: "already_migrated" }
  | { kind: "no_redis" }
  | { kind: "copied"; telemetry: number; skips: number }
  | { kind: "failed"; message: string };

const numberOrNull = (value: string | undefined): number | null => {
  if (value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const textOrNull = (value: string | undefined): string | null =>
  value === undefined || value === "" ? null : value;

// Copies what it can. Returns how many rows each table got, so the caller can log a real number.
export const copyRedisState = (
  db: DatabaseSync,
  raw: RawRedisKeys,
  now: string = new Date().toISOString(),
): { telemetry: number; skips: number; skipped: number } => {
  const upsertTelemetry = db.prepare(
    `INSERT INTO download_telemetry
       (download_id, batch_id, bytes_transferred, percent_complete, speed_bps,
        progress_sampled_at, slskd_state, progress_changed_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(download_id) DO UPDATE SET
       batch_id = excluded.batch_id,
       bytes_transferred = excluded.bytes_transferred,
       percent_complete = excluded.percent_complete,
       speed_bps = excluded.speed_bps,
       progress_sampled_at = excluded.progress_sampled_at,
       slskd_state = excluded.slskd_state,
       progress_changed_at = excluded.progress_changed_at,
       updated_at = excluded.updated_at`,
  );
  const upsertSkip = db.prepare(
    `INSERT INTO peer_skips (username, accrued_ms, window_ms) VALUES (?, ?, ?)
     ON CONFLICT(username) DO UPDATE SET accrued_ms = excluded.accrued_ms, window_ms = excluded.window_ms`,
  );
  // A sample for a download row that no longer exists would violate the foreign key. Skipping it is correct: the
  // row it described is gone. Counted, so a total mismatch is visible rather than silent.
  const downloadExists = db.prepare("SELECT 1 AS ok FROM downloads WHERE id = ?");

  let telemetry = 0;
  let skips = 0;
  let skipped = 0;
  db.exec("BEGIN");
  try {
    for (const entry of raw.telemetry) {
      if (downloadExists.get(entry.downloadId) === undefined) {
        skipped += 1;
        continue;
      }
      const batchId = entry.fields["batchId"] ?? "";
      // Without a batch id the sample cannot be matched to the transfer it describes.
      if (batchId === "") {
        skipped += 1;
        continue;
      }
      upsertTelemetry.run(
        entry.downloadId,
        batchId,
        numberOrNull(entry.fields["bytesTransferred"]),
        numberOrNull(entry.fields["percentComplete"]),
        numberOrNull(entry.fields["speedBps"]),
        textOrNull(entry.fields["progressSampledAt"]),
        textOrNull(entry.fields["slskdState"]),
        textOrNull(entry.fields["progressChangedAt"]),
        now,
      );
      telemetry += 1;
    }
    for (const entry of raw.skips) {
      const windowMs = numberOrNull(entry.fields["windowMs"]);
      if (windowMs === null) continue;
      upsertSkip.run(entry.username, numberOrNull(entry.fields["accruedMs"]) ?? 0, windowMs);
      skips += 1;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { telemetry, skips, skipped };
};

export type MigrationDeps = {
  dataDir: string;
  // Reads what Redis still holds. Returns null when Redis is not running, which is the normal case now.
  readRedis?: () => Promise<RawRedisKeys | null>;
  // Stops the container once the copy is done, so nothing keeps writing to a store nobody reads.
  stopRedis?: () => Promise<{ ok: boolean; output: string }>;
  log?: (message: string) => void;
};

export const migrateRedisState = async (
  db: DatabaseSync,
  deps: MigrationDeps,
): Promise<MigrationOutcome> => {
  const markerPath = join(deps.dataDir, REDIS_MARKER);
  const log = deps.log ?? ((message: string) => console.log(message));
  if (existsSync(markerPath) && readFileSync(markerPath, "utf8").trim() === RUNTIME_SQLITE) {
    return { kind: "already_migrated" };
  }

  let raw: RawRedisKeys | null = null;
  try {
    raw = deps.readRedis === undefined ? null : await deps.readRedis();
  } catch (error) {
    // A Redis that will not answer is the same as one that is not there: the marker still gets written, because the
    // app no longer depends on Redis and retrying forever would only delay the upgrade.
    log(`Redis state could not be read, starting fresh: ${error instanceof Error ? error.message : String(error)}`);
    raw = null;
  }

  try {
    if (raw === null) {
      writeFileSync(markerPath, RUNTIME_SQLITE, "utf8");
      return { kind: "no_redis" };
    }
    const copied = copyRedisState(db, raw);
    // Only after the copy: a failure above leaves the marker unwritten so a later boot retries.
    writeFileSync(markerPath, RUNTIME_SQLITE, "utf8");
    // The container is not deleted: its volume stays on disk, which is what makes a rollback possible.
    if (deps.stopRedis !== undefined) {
      const stopped = await deps.stopRedis();
      if (!stopped.ok) log(`The Redis container could not be stopped: ${stopped.output}`);
    }
    log(
      `Redis state moved to SQLite: ${copied.telemetry} telemetry rows, ${copied.skips} peer skips` +
        `${copied.skipped > 0 ? `, ${copied.skipped} skipped (download row gone or no batch id)` : ""}.`,
    );
    return { kind: "copied", telemetry: copied.telemetry, skips: copied.skips };
  } catch (error) {
    return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
  }
};
