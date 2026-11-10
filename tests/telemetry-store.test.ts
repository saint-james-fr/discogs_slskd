import { readFileSync } from "node:fs";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { REDIS_GUARD_RETRY_MS } from "../src/downloads/redis-guard.ts";
import {
  createTelemetryStore,
  readPendingTelemetry,
  telemetryFor,
  type Telemetry,
} from "../src/downloads/telemetry-store.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { connectTestRedis } from "./helpers/redis-test.ts";
import { createRedis } from "../src/live/stream.ts";

// Real Redis, database 10. No other suite uses it, so flushing it is safe.
const TEST_REDIS_URL = process.env["REDIS_TEST_TELEMETRY_URL"] ?? "redis://localhost:6380/10";
const SEVEN_DAYS_S = 7 * 24 * 60 * 60;
const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const sample = (batchId: string, overrides: Partial<Telemetry> = {}): Telemetry => ({
  batchId,
  bytesTransferred: 2_000,
  percentComplete: 20,
  speedBps: 1_500,
  progressSampledAt: "2026-10-21T10:00:00.000Z",
  slskdState: "InProgress",
  progressChangedAt: "2026-10-21T09:59:00.000Z",
  ...overrides,
});

describe("download telemetry store", () => {
  const redis = createRedis(TEST_REDIS_URL);
  let logs: string[] = [];

  const storeOf = () => createTelemetryStore({ redis, log: (message) => logs.push(message) });

  // Redis is "down" for the store once the client has closed its socket. Commands then fail at once.
  const stopRedis = async () => {
    const ended = once(redis, "end");
    redis.disconnect();
    await ended;
  };

  beforeAll(async () => {
    await connectTestRedis(redis);
  });

  beforeEach(async () => {
    logs = [];
    await connectTestRedis(redis);
    await redis.flushdb();
  });

  afterAll(() => {
    redis.disconnect();
  });

  it("round-trips a sample, including fields that are not known yet", async () => {
    const store = storeOf();
    const unknown = sample("batch-1", {
      bytesTransferred: null,
      percentComplete: null,
      speedBps: null,
      progressSampledAt: null,
      slskdState: null,
      progressChangedAt: null,
    });

    expect(await store.write(new Map([[7, sample("batch-1")], [8, unknown]]))).toBe(true);
    const read = await store.read([7, 8, 9]);

    expect(read).toEqual(
      new Map([
        [7, sample("batch-1")],
        [8, unknown],
      ]),
    );
  });

  it("keeps each sample for seven days from its last write", async () => {
    const store = storeOf();
    await store.write(new Map([[7, sample("batch-1")]]));

    const ttl = await redis.ttl("download:7");
    expect(ttl).toBeGreaterThan(SEVEN_DAYS_S - 60);
    expect(ttl).toBeLessThanOrEqual(SEVEN_DAYS_S);
  });

  it("forgets the samples of the downloads it is given", async () => {
    const store = storeOf();
    await store.write(
      new Map([
        [7, sample("batch-1")],
        [8, sample("batch-1")],
      ]),
    );

    expect(await store.forget([7])).toBe(true);
    expect([...((await store.read([7, 8])) ?? new Map()).keys()]).toEqual([8]);
  });

  it("reads nothing without touching Redis when given no ids", async () => {
    await stopRedis();
    expect(await storeOf().read([])).toEqual(new Map());
    expect(logs).toEqual([]);
  });

  it("reports an outage as null, logs it once, and resumes when Redis is back", async () => {
    const store = storeOf();
    await store.write(new Map([[7, sample("batch-1")]]));
    await stopRedis();

    expect(await store.read([7])).toBeNull();
    expect(await store.read([7])).toBeNull();
    expect(await store.write(new Map([[7, sample("batch-1")]]))).toBe(false);
    expect(await store.forget([7])).toBe(false);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^Download telemetry paused: Redis unavailable/);

    await connectTestRedis(redis);
    await sleep(REDIS_GUARD_RETRY_MS + 50);
    expect((await store.read([7]))?.get(7)).toEqual(sample("batch-1"));
  });

  it("ignores a sample that belongs to another batch of the same download", () => {
    const samples = new Map([[7, sample("batch-1")]]);
    expect(telemetryFor(samples, 7, "batch-1")).toEqual(sample("batch-1"));
    expect(telemetryFor(samples, 7, "batch-2")).toBeNull();
    expect(telemetryFor(samples, 8, "batch-1")).toBeNull();
  });

  it("reads samples only for the downloads that are queued or transferring", async () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
    const releaseId = (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number })
      .release_id;
    const searchId = Number(
      db
        .prepare("INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 's', 'q', 'completed', 'now')")
        .run(releaseId).lastInsertRowid,
    );
    const candidateId = Number(
      db
        .prepare(
          "INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength) VALUES (?, ?, 'peer', 'dir', 1, 100, 'flac', 1, 'strong')",
        )
        .run(searchId, releaseId).lastInsertRowid,
    );
    const fileId = Number(
      db
        .prepare("INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (?, 'x.flac', 100, 'flac')")
        .run(candidateId).lastInsertRowid,
    );
    for (const state of ["downloading", "completed", "queued"]) {
      db.prepare(
        "INSERT INTO downloads (release_id, candidate_file_id, state, slskd_batch_id, updated_at) VALUES (?, ?, ?, 'batch-1', 'now')",
      ).run(releaseId, fileId, state);
    }

    const store = storeOf();
    await store.write(
      new Map([
        [1, sample("batch-1")],
        [2, sample("batch-1")],
        [3, sample("batch-1")],
      ]),
    );

    expect([...(await readPendingTelemetry(db, store)).keys()].sort()).toEqual([1, 3]);
    db.close();
  });
});
