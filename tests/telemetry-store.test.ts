import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import {
  createTelemetryStore,
  readPendingTelemetry,
  telemetryFor,
  type Telemetry,
} from "../src/downloads/telemetry-store.ts";
import { importCollection } from "../src/import/upsert-releases.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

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

// Telemetry used to be Redis hashes; these assert the SQLite replacement keeps the same observable behaviour.
describe("download telemetry store", () => {
  let db: DatabaseSync;
  let logs: string[] = [];
  let nowMs = Date.parse("2026-11-10T12:00:00.000Z");

  const storeOf = () => createTelemetryStore({ db, log: (message) => logs.push(message), now: () => nowMs });

  // A download row must exist first: the table has a foreign key that cascades on delete.
  const seedDownload = (id: number): void => {
    const releaseId = (
      db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number }
    ).release_id;
    const searchId = Number(
      db
        .prepare(
          "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 's', 'q', 'completed', 'now')",
        )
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
        .prepare(
          "INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (?, 'x.flac', 100, 'flac')",
        )
        .run(candidateId).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, slskd_batch_id, updated_at) VALUES (?, ?, ?, 'downloading', 'batch-1', 'now')",
    ).run(id, releaseId, fileId);
  };

  beforeEach(() => {
    logs = [];
    nowMs = Date.parse("2026-11-10T12:00:00.000Z");
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, {
      filename: "collection.csv",
      text: fixtureText,
      importedAt: "2026-10-20T20:00:00.000Z",
    });
  });

  afterEach(() => {
    db.close();
  });

  it("round-trips a sample, including fields that are not known yet", async () => {
    const store = storeOf();
    seedDownload(7);
    seedDownload(8);
    const unknown = sample("batch-1", {
      bytesTransferred: null,
      percentComplete: null,
      speedBps: null,
      progressSampledAt: null,
      slskdState: null,
      progressChangedAt: null,
    });

    expect(
      await store.write(
        new Map([
          [7, sample("batch-1")],
          [8, unknown],
        ]),
      ),
    ).toBe(true);
    const read = await store.read([7, 8, 9]);

    expect(read).toEqual(
      new Map([
        [7, sample("batch-1")],
        [8, unknown],
      ]),
    );
  });

  it("stamps the write time, and sweeps samples older than seven days", async () => {
    const store = storeOf();
    seedDownload(7);
    await store.write(new Map([[7, sample("batch-1")]]));

    const stamped = (db.prepare("SELECT updated_at FROM download_telemetry WHERE download_id = 7").get() as {
      updated_at: string;
    }).updated_at;
    expect(stamped).toBe(new Date(nowMs).toISOString());

    // Six days on: still fresh.
    nowMs += 6 * 24 * 60 * 60 * 1000;
    await store.sweep();
    expect(await store.read([7])).toEqual(new Map([[7, sample("batch-1")]]));

    // Eight days after the write: gone.
    nowMs += 2 * 24 * 60 * 60 * 1000;
    await store.sweep();
    expect(await store.read([7])).toEqual(new Map());
    expect(nowMs - Date.parse(stamped)).toBeGreaterThan(SEVEN_DAYS_MS);
  });

  it("forgets the samples of the downloads it is given", async () => {
    const store = storeOf();
    seedDownload(7);
    seedDownload(8);
    await store.write(
      new Map([
        [7, sample("batch-1")],
        [8, sample("batch-1")],
      ]),
    );

    expect(await store.forget([7])).toBe(true);
    expect([...((await store.read([7, 8])) ?? new Map()).keys()]).toEqual([8]);
  });

  it("reads nothing when given no ids", async () => {
    expect(await storeOf().read([])).toEqual(new Map());
    expect(logs).toEqual([]);
  });

  it("drops a sample when its download row is deleted", async () => {
    const store = storeOf();
    seedDownload(7);
    await store.write(new Map([[7, sample("batch-1")]]));

    // A superseded batch deletes download rows; an orphaned sample would be invisible state that never sweeps.
    db.prepare("DELETE FROM downloads WHERE id = 7").run();
    expect(await store.read([7])).toEqual(new Map());
  });

  it("reports a storage failure as null, logs it once, and resumes when it clears", async () => {
    const store = storeOf();
    seedDownload(7);
    await store.write(new Map([[7, sample("batch-1")]]));

    // Dropping the table is the closest analogue to the old "Redis is down": every statement fails.
    db.exec("DROP TABLE download_telemetry");
    expect(await store.read([7])).toBeNull();
    expect(await store.read([7])).toBeNull();
    expect(await store.write(new Map([[7, sample("batch-1")]]))).toBe(false);
    expect(await store.forget([7])).toBe(false);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^Download telemetry paused:/);

    // Restoring the table makes the next call succeed, and the guard resets.
    createSchema(db);
    expect(await store.read([7])).toEqual(new Map());
  });

  it("ignores a sample that belongs to another batch of the same download", () => {
    const samples = new Map([[7, sample("batch-1")]]);
    expect(telemetryFor(samples, 7, "batch-1")).toEqual(sample("batch-1"));
    expect(telemetryFor(samples, 7, "batch-2")).toBeNull();
    expect(telemetryFor(samples, 8, "batch-1")).toBeNull();
  });

  it("reads samples only for the downloads that are queued or transferring", async () => {
    const releaseId = (
      db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number }
    ).release_id;
    const searchId = Number(
      db
        .prepare(
          "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 's', 'q', 'completed', 'now')",
        )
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
        .prepare(
          "INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (?, 'x.flac', 100, 'flac')",
        )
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
  });
});
