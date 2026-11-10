import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import {
  copyRedisState,
  migrateRedisState,
  REDIS_MARKER,
  RUNTIME_SQLITE,
  type RawRedisKeys,
} from "../src/db/redis-migration.ts";

// The upgrade path from Redis to SQLite: copy what is still readable, stop the container once, write a marker, and
// never let a failure block the app or cause a second copy.

const rawState = (): RawRedisKeys => ({
  telemetry: [
    {
      downloadId: 1,
      fields: {
        batchId: "batch-1",
        bytesTransferred: "4096",
        percentComplete: "42.5",
        speedBps: "1024",
        progressSampledAt: "2026-11-10T10:00:00.000Z",
        slskdState: "InProgress",
        progressChangedAt: "2026-11-10T09:59:00.000Z",
      },
    },
    // A sample for a download row that no longer exists. The foreign key would reject it; it must be skipped.
    { downloadId: 99, fields: { batchId: "batch-1", bytesTransferred: "1" } },
  ],
  skips: [
    { username: "ghost", fields: { accruedMs: "120000", windowMs: "3600000" } },
    // No window: a skip with nothing to reach is not a skip.
    { username: "broken", fields: { accruedMs: "5" } },
  ],
});

describe("redis state migration", () => {
  let db: DatabaseSync;
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "redis-migration-"));
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    // A download row so the telemetry foreign key has something to point at.
    db.exec(`
      INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, in_collection, created_at, updated_at)
      VALUES (1000, 'cat', 'Artist', 'Artist', 'Title', 'downloading', 1, '2026-01-01', '2026-01-01');
      INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at)
      VALUES (1, 1000, 's1', 'q', 'completed', '2026-01-01');
      INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength)
      VALUES (1, 1, 1000, 'peer', 'dir', 1, 100, 'flac', 1, 'strong');
      INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension)
      VALUES (10, 1, 'a.flac', 100, 'flac');
      INSERT INTO downloads (id, release_id, candidate_file_id, state, updated_at)
      VALUES (1, 1000, 10, 'downloading', '2026-01-01');
    `);
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("copies telemetry and skip windows, skipping rows that cannot be used", () => {
    const copied = copyRedisState(db, rawState());
    // The orphaned sample is counted rather than silently dropped: a 9,928-in-0-out migration must be visible.
    expect(copied).toEqual({ telemetry: 1, skips: 1, skipped: 1 });

    const telemetry = db.prepare("SELECT * FROM download_telemetry WHERE download_id = 1").get() as Record<string, unknown>;
    expect(telemetry["batch_id"]).toBe("batch-1");
    expect(telemetry["percent_complete"]).toBe(42.5);
    expect(telemetry["slskd_state"]).toBe("InProgress");

    const skips = db.prepare("SELECT username, accrued_ms, window_ms FROM peer_skips").all() as {
      username: string;
      accrued_ms: number;
      window_ms: number;
    }[];
    expect(skips).toEqual([{ username: "ghost", accrued_ms: 120000, window_ms: 3600000 }]);
  });

  it("stops the container once and marks the install as migrated", async () => {
    const stopRedis = vi.fn(async () => ({ ok: true, output: "" }));
    const outcome = await migrateRedisState(db, {
      dataDir: dir,
      readRedis: async () => rawState(),
      stopRedis,
      log: () => undefined,
    });

    expect(outcome).toEqual({ kind: "copied", telemetry: 1, skips: 1 });
    expect(stopRedis).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(dir, REDIS_MARKER), "utf8").trim()).toBe(RUNTIME_SQLITE);
  });

  it("is a no-op on the second boot, and does not stop anything again", async () => {
    const stopRedis = vi.fn(async () => ({ ok: true, output: "" }));
    const readRedis = vi.fn(async () => rawState());
    await migrateRedisState(db, { dataDir: dir, readRedis, stopRedis, log: () => undefined });
    const second = await migrateRedisState(db, { dataDir: dir, readRedis, stopRedis, log: () => undefined });

    expect(second.kind).toBe("already_migrated");
    expect(readRedis).toHaveBeenCalledTimes(1);
    expect(stopRedis).toHaveBeenCalledTimes(1);
  });

  it("marks a fresh install as done without ever touching docker", async () => {
    const readRedis = vi.fn(async () => null);
    const stopRedis = vi.fn(async () => ({ ok: true, output: "" }));
    const outcome = await migrateRedisState(db, { dataDir: dir, readRedis, stopRedis, log: () => undefined });

    expect(outcome.kind).toBe("no_redis");
    expect(stopRedis).not.toHaveBeenCalled();
    expect(existsSync(join(dir, REDIS_MARKER))).toBe(true);
  });

  it("still writes the marker when Redis cannot be read, so an upgrade is never blocked", async () => {
    const outcome = await migrateRedisState(db, {
      dataDir: dir,
      readRedis: async () => {
        throw new Error("Cannot connect to the Docker daemon");
      },
      log: () => undefined,
    });

    expect(outcome.kind).toBe("no_redis");
    expect(existsSync(join(dir, REDIS_MARKER))).toBe(true);
  });

  it("leaves the marker unwritten when the copy itself fails, so a later boot retries", async () => {
    // A table that is gone makes the insert throw inside the transaction.
    db.exec("DROP TABLE download_telemetry");
    const outcome = await migrateRedisState(db, {
      dataDir: dir,
      readRedis: async () => rawState(),
      log: () => undefined,
    });

    expect(outcome.kind).toBe("failed");
    expect(existsSync(join(dir, REDIS_MARKER))).toBe(false);
  });
});
