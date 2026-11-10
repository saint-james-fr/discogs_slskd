import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { logActivity, recentActivity } from "../src/monitor/activity-log.ts";
import type { MonitorSnapshot } from "../src/monitor/monitor-snapshot.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, flacFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");

const config: AppConfig = {
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  batchSize: 2,
  searchConcurrency: 2,
  searchTimeoutMs: 1000,
  slskd: null,
  downloadsDir: "",
  incompleteDir: "",
  libraryDir: "",
  discogs: null,
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("activity log", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  it("returns the newest entries first", () => {
    logActivity(db, { level: "info", scope: "search", releaseId: null, message: "first" });
    logActivity(db, { level: "warn", scope: "download", releaseId: null, message: "second" });
    expect(recentActivity(db, 10).map((entry) => entry.message)).toEqual(["second", "first"]);
  });

  it("keeps only the newest 5000 entries", () => {
    for (let index = 0; index < 5005; index += 1) {
      logActivity(db, { level: "info", scope: "search", releaseId: null, message: `n${index}` });
    }
    const logs = recentActivity(db, 10_000);
    expect(logs).toHaveLength(5000);
    expect(logs[0]?.message).toBe("n5004");
  });
});

describe("monitor snapshot", () => {
  let db: DatabaseSync;
  let telemetry: MemoryTelemetry;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    telemetry = createMemoryTelemetry();
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
  });

  afterEach(() => {
    db.close();
  });

  const pickReleaseIds = (count: number): number[] =>
    (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT ?").all(count) as { release_id: number }[]).map(
      (row) => row.release_id,
    );

  // Seeds a chosen candidate from a peer, with one file that slskd reports as waiting in the peer's queue.
  const seedQueuedDownload = (releaseId: number, slskdState: string): void => {
    const search = db
      .prepare("INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 'seed', 'q', 'completed', ?)")
      .run(releaseId, "2026-10-21T10:00:00.000Z");
    const candidate = db
      .prepare(
        `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier,
           upload_speed, free_upload_slots, queue_length, score, match_strength, is_chosen)
         VALUES (?, ?, 'peer-a', 'Music/album', 1, 100, 'flac', 1000, 0, 7, 1, 'strong', 1)`,
      )
      .run(Number(search.lastInsertRowid), releaseId);
    const file = db
      .prepare("INSERT INTO candidate_files (candidate_id, remote_filename, size, extension, is_locked) VALUES (?, 'a.flac', 100, 'flac', 0)")
      .run(Number(candidate.lastInsertRowid));
    const download = db
      .prepare("INSERT INTO downloads (release_id, candidate_file_id, state, slskd_batch_id, updated_at) VALUES (?, ?, 'queued', 'batch-seed', ?)")
      .run(releaseId, Number(file.lastInsertRowid), "2026-10-21T10:00:00.000Z");
    // slskd's own state comes from the telemetry sample a poll writes.
    telemetry.samples.set(Number(download.lastInsertRowid), {
      batchId: "batch-seed",
      bytesTransferred: null,
      percentComplete: null,
      speedBps: null,
      progressSampledAt: null,
      slskdState,
      progressChangedAt: null,
    });
    db.prepare("UPDATE releases SET status = 'queued' WHERE release_id = ?").run(releaseId);
  };

  it("explains a waiting download with the source's queue and the transfer state", async () => {
    const [releaseId = 0] = pickReleaseIds(1);
    seedQueuedDownload(releaseId, "Queued, Remotely");
    const app = buildApp(db, { config, batchRunner: null, telemetry });
    await app.ready();

    const response = await app.inject({ method: "GET", url: "/api/monitor" });
    await app.close();

    expect(response.statusCode).toBe(200);
    const body = response.json<MonitorSnapshot>();
    expect(body.searches).toBeNull();
    expect(body.downloads).toHaveLength(1);
    expect(body.downloads[0]).toMatchObject({
      releaseId,
      status: "queued",
      filesDone: 0,
      filesTotal: 1,
      slskdState: "Queued, Remotely",
      peer: { username: "peer-a", hasFreeUploadSlot: false, queueLength: 7 },
      reason: "Waiting in this user's upload queue",
    });
  });

  it("explains a waiting download held back for a free local slot", async () => {
    const [releaseId = 0] = pickReleaseIds(1);
    seedQueuedDownload(releaseId, "Queued, Locally");
    const app = buildApp(db, { config, batchRunner: null, telemetry });
    await app.ready();

    const body = (await app.inject({ method: "GET", url: "/api/monitor" })).json<MonitorSnapshot>();
    await app.close();

    expect(body.downloads[0]?.reason).toBe("Waiting for a free download slot");
  });

  it("does not count a superseded file in the release's file total", async () => {
    const [releaseId = 0] = pickReleaseIds(1);
    seedQueuedDownload(releaseId, "Queued, Remotely");
    const file = db.prepare("SELECT id FROM candidate_files ORDER BY id DESC LIMIT 1").get() as { id: number };
    db.prepare("INSERT INTO downloads (release_id, candidate_file_id, state, updated_at) VALUES (?, ?, 'superseded', ?)").run(
      releaseId,
      file.id,
      "2026-10-21T10:00:00.000Z",
    );
    const app = buildApp(db, { config, batchRunner: null, telemetry });
    await app.ready();

    const body = (await app.inject({ method: "GET", url: "/api/monitor" })).json<MonitorSnapshot>();
    await app.close();

    expect(body.downloads[0]).toMatchObject({ filesTotal: 1, filesDone: 0 });
  });

  // R33, R34: Monitor keeps the queue and gains the Candidates count, which links to Waiting.
  it("reports how many releases are waiting for a candidate to be picked", async () => {
    const [first = 0, second = 0] = pickReleaseIds(2);
    db.prepare("UPDATE releases SET status = 'candidates_found' WHERE release_id IN (?, ?)").run(first, second);
    const app = buildApp(db, { config, batchRunner: null, telemetry });
    await app.ready();

    const body = (await app.inject({ method: "GET", url: "/api/monitor" })).json<MonitorSnapshot>();
    await app.close();

    expect(body.candidatesFound).toBe(2);
  });

  // R30, KTD8: the Downloads page and the Monitor snapshot describe a transfer the same way.
  it("serves the same active transfers on /api/downloads as in the snapshot", async () => {
    const [releaseId = 0] = pickReleaseIds(1);
    seedQueuedDownload(releaseId, "Queued, Remotely");
    const app = buildApp(db, { config, batchRunner: null, telemetry });
    await app.ready();

    const downloads = (await app.inject({ method: "GET", url: "/api/downloads" })).json<MonitorSnapshot["downloads"]>();
    const snapshot = (await app.inject({ method: "GET", url: "/api/monitor" })).json<MonitorSnapshot>();
    await app.close();

    expect(downloads).toEqual(snapshot.downloads);
    expect(downloads[0]).toMatchObject({ releaseId, status: "queued" });
  });

  // R21, AE5: a downloaded release is not in the active set. Downloads is about work in flight.
  it("leaves downloaded releases out of the active set", async () => {
    const [releaseId = 0] = pickReleaseIds(1);
    seedQueuedDownload(releaseId, "Queued, Remotely");
    db.prepare("UPDATE releases SET status = 'downloaded' WHERE release_id = ?").run(releaseId);
    const app = buildApp(db, { config, batchRunner: null, telemetry });
    await app.ready();

    const downloads = (await app.inject({ method: "GET", url: "/api/downloads" })).json<MonitorSnapshot["downloads"]>();
    await app.close();

    expect(downloads).toEqual([]);
  });

  // The footer names the transfers it is summarizing, so the order must not move under it between polls. A poll's
  // settle rewrites releases.updated_at for every in-progress release, so ordering by it reshuffled the list.
  it("keeps the order when a poll touches updated_at between reads", async () => {
    const releaseIds = pickReleaseIds(3);
    for (const releaseId of releaseIds) seedQueuedDownload(releaseId, "Queued, Remotely");
    db.prepare("UPDATE releases SET updated_at = '2026-10-21T10:00:00.000Z' WHERE release_id IN (?, ?, ?)").run(...releaseIds);
    const app = buildApp(db, { config, batchRunner: null, telemetry });
    await app.ready();

    const read = async (): Promise<number[]> =>
      (await app.inject({ method: "GET", url: "/api/downloads" }))
        .json<MonitorSnapshot["downloads"]>()
        .map((row) => row.releaseId);

    const first = await read();
    // What a poll's settle does: rewrites updated_at for every in-progress release, a few milliseconds apart, in
    // whatever order the rows come back. Ordering by that column reordered the list on each refetch.
    releaseIds.forEach((releaseId, index) => {
      db.prepare("UPDATE releases SET updated_at = ? WHERE release_id = ?").run(
        `2026-10-21T10:0${5 + index}:00.000Z`,
        releaseId,
      );
    });
    const second = await read();
    await app.close();

    expect(second).toEqual(first);
    expect([...second].sort()).toEqual([...releaseIds].sort());
  });
});

describe("monitor against a fake slskd", () => {
  let db: DatabaseSync;
  let fake: FakeSlskd | null = null;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
  });

  afterEach(async () => {
    await fake?.close();
    fake = null;
    db.close();
  });

  const pickReleaseIds = (count: number): number[] =>
    (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT ?").all(count) as { release_id: number }[]).map(
      (row) => row.release_id,
    );

  const makeRunner = (baseUrl: string, concurrency = config.searchConcurrency): BatchRunner =>
    createBatchRunner({
      db,
      batchSize: config.batchSize,
      concurrency,
      search: {
        client: createSlskdClient({ baseUrl, apiKey: FAKE_API_KEY, requestTimeoutMs: 2000, rateLimitBackoffMs: 5 }),
        searchTimeoutMs: config.searchTimeoutMs,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
      },
    });

  const waitForState = async (runner: BatchRunner, batchId: string): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const batch = runner.getBatch(batchId);
      if (batch && (batch.state === "completed" || batch.state === "failed")) return;
      await sleep(10);
    }
    throw new Error("batch did not finish");
  };

  it("shows the batch holding the only search slot, the batch waiting for one, and the log for both", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 20 });
    const runner = makeRunner(fake.baseUrl, 1);
    const [first = 0, second = 0] = pickReleaseIds(2);
    const started = runner.start([first]);
    const queued = runner.start([second]);
    if (started.kind !== "started" || queued.kind !== "started") throw new Error("expected both batches to start");

    const app = buildApp(db, { config, batchRunner: runner, telemetry: createMemoryTelemetry() });
    await app.ready();
    const body = (await app.inject({ method: "GET", url: "/api/monitor" })).json<MonitorSnapshot>();

    expect(body.searches?.running.map((batch) => batch.id)).toEqual([started.batchId]);
    expect(body.searches?.queued.map((batch) => batch.id)).toEqual([queued.batchId]);
    expect(body.searches?.searchingCount).toBe(1);
    const messages = body.logs.map((entry) => entry.message);
    expect(messages).toEqual(expect.arrayContaining([expect.stringContaining("sharing search slots with 1 unfinished batch")]));
    expect(messages).toEqual(expect.arrayContaining([expect.stringContaining("started: 1 releases")]));

    await waitForState(runner, started.batchId);
    await waitForState(runner, queued.batchId);
    const finished = (await app.inject({ method: "GET", url: "/api/monitor" })).json<MonitorSnapshot>();
    await app.close();

    expect(finished.searches).toMatchObject({ running: [], queued: [], searchingCount: 0 });
    const finishedMessages = finished.logs.map((entry) => entry.message);
    expect(finishedMessages).toEqual(expect.arrayContaining([expect.stringMatching(/^Search ".*": \d+ candidates from/)]));
    expect(finishedMessages).toEqual(expect.arrayContaining([expect.stringContaining("finished: 1 searched, 0 failed")]));
  });

  // The shell's toast reads one line by id: the socket event carries only the id, and a whole Monitor snapshot for a
  // single warning is far more work than the warning is worth.
  describe("GET /api/activity/:id", () => {
    it("returns the line the socket just announced", async () => {
      const app = buildApp(db, { config, batchRunner: null, telemetry: createMemoryTelemetry() });
      await app.ready();
      logActivity(db, { level: "warn", scope: "download", releaseId: null, message: "Paused: the library folder could not be read." });
      const [latest] = recentActivity(db, 1);

      const response = await app.inject({ method: "GET", url: `/api/activity/${latest?.id ?? 0}` });
      await app.close();

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        id: latest?.id,
        level: "warn",
        releaseId: null,
        message: "Paused: the library folder could not be read.",
      });
    });

    it("answers 404 for an entry the log has already trimmed", async () => {
      const app = buildApp(db, { config, batchRunner: null, telemetry: createMemoryTelemetry() });
      await app.ready();
      const response = await app.inject({ method: "GET", url: "/api/activity/99999999" });
      await app.close();
      expect(response.statusCode).toBe(404);
    });

    it("rejects an id that is not a positive integer", async () => {
      const app = buildApp(db, { config, batchRunner: null, telemetry: createMemoryTelemetry() });
      await app.ready();
      const response = await app.inject({ method: "GET", url: "/api/activity/not-a-number" });
      await app.close();
      // A malformed id is the caller's mistake (400); only a well-formed one that the log has trimmed is 404.
      expect(response.statusCode).toBe(400);
    });
  });
});
