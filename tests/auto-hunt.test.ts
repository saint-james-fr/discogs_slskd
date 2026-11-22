import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createAutoHuntOrchestrator } from "../src/auto-hunt/orchestrator.ts";
import { buildApp } from "../src/app.ts";
import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import { saveAutoHuntSettings } from "../src/settings/auto-hunt-settings.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Long enough for a detached auto sweep's 1s bulk pace to elapse and finish its work against an open store.
const BULK_SETTLE_MS = 1_500;

const waitForOpenBatches = async (database: DatabaseSync): Promise<void> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const row = database
      .prepare("SELECT COUNT(*) AS n FROM batches WHERE state IN ('queued', 'running')")
      .get() as { n: number };
    if (row.n === 0) return;
    await sleep(25);
  }
};

const config: AppConfig = {
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 1000,
  slskd: null,
  downloadsDir: "",
  incompleteDir: "",
  libraryDir: "",
  discogs: null,
};

describe("auto hunt", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;
  let service: DownloadService;
  let telemetry: MemoryTelemetry;
  let orchestrator: ReturnType<typeof createAutoHuntOrchestrator>;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "auto-hunt-test-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir, { recursive: true });
    mkdirSync(libraryDir, { recursive: true });

    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });

    fake = await startFakeSlskd({ respond: albumFor, downloadsDir });
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    telemetry = createMemoryTelemetry();
    service = createDownloadService({ db, client, telemetry, downloadsDir, libraryDir });
    orchestrator = createAutoHuntOrchestrator({
      db,
      getRunner: () => runner,
      getDownloads: () => service,
      dirs: { downloadsDir, libraryDir },
    });
    runner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      onBatchCompleted: () => {
        orchestrator.maybeSweepDownloads();
        orchestrator.maybeTopUpHunts();
      },
      search: {
        client,
        searchTimeoutMs: 1000,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
        afterReleaseSearch: (releaseId, status) => orchestrator.onReleaseSearchSettled(releaseId, status),
      },
    });
  });

  afterEach(async () => {
    await waitForOpenBatches(db);
    await fake.close();
    // Auto's own sweeps are detached and wait on the bulk pace, so one can still be mid-flight here. The orchestrator
    // swallows a closed store, but closing underneath a write is still a race worth not running: let the last tick land.
    await sleep(BULK_SETTLE_MS);
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const buildTestApp = () =>
    buildApp(db, {
      config: { ...config, downloadsDir, libraryDir, slskd: { baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY } },
      batchRunner: runner,
      downloadService: service,
      telemetry,
      autoHunt: orchestrator,
    });

  it("rejects filter changes while auto is on", async () => {
    saveAutoHuntSettings(db, { enabled: true, filter: {} });
    const app = buildTestApp();
    await app.ready();
    const response = await app.inject({
      method: "PATCH",
      url: "/api/auto-hunt",
      payload: { filter: { q: "test" } },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("turning auto off cancels queued batches waiting for a search slot", async () => {
    await fake.close();
    fake = await startFakeSlskd({ respond: albumFor, pendingPolls: 40 });
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    runner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 1,
      onBatchCompleted: () => {
        orchestrator.maybeSweepDownloads();
        orchestrator.maybeTopUpHunts();
      },
      search: {
        client,
        searchTimeoutMs: 1000,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
        afterReleaseSearch: (releaseId, status) => orchestrator.onReleaseSearchSettled(releaseId, status),
      },
    });
    const rows = db
      .prepare("SELECT release_id FROM releases WHERE status = 'not_searched' LIMIT 2")
      .all() as { release_id: number }[];
    const first = rows[0]?.release_id;
    const second = rows[1]?.release_id;
    if (first === undefined || second === undefined) throw new Error("expected two releases");
    const started = runner.start([first]);
    const queued = runner.start([second]);
    if (started.kind !== "started" || queued.kind !== "started") throw new Error("expected batches");
    expect(runner.describeQueue().queued).toHaveLength(1);

    const app = buildTestApp();
    await app.ready();
    saveAutoHuntSettings(db, { enabled: true });
    const response = await app.inject({
      method: "PATCH",
      url: "/api/auto-hunt",
      payload: { enabled: false },
    });
    expect(response.statusCode).toBe(200);
    expect(runner.describeQueue().queued).toHaveLength(0);
    await waitForOpenBatches(db);
    await app.close();
  });

  it("enabling auto queues a hunt batch for not_searched releases", async () => {
    const app = buildTestApp();
    await app.ready();
    const before = db.prepare("SELECT COUNT(*) AS n FROM batches").get() as { n: number };
    const response = await app.inject({
      method: "PATCH",
      url: "/api/auto-hunt",
      payload: { enabled: true, filter: {} },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().enabled).toBe(true);
    const after = db.prepare("SELECT COUNT(*) AS n FROM batches").get() as { n: number };
    expect(after.n).toBeGreaterThan(before.n);
    await waitForOpenBatches(db);
    await app.close();
  });

  it("saves decade and genre filters in scope", async () => {
    const app = buildTestApp();
    await app.ready();
    const response = await app.inject({
      method: "PATCH",
      url: "/api/auto-hunt",
      payload: { filter: { decades: [1980], genres: ["Electronic"] } },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().filter).toEqual({ decades: [1980], genres: ["Electronic"] });
    await app.close();
  });

  it("reports phase off, running, then done as the scope empties", async () => {
    expect((await orchestrator.snapshot()).phase).toBe("off");
    saveAutoHuntSettings(db, { enabled: true, filter: {} });
    expect((await orchestrator.snapshot()).phase).toBe("running");
    saveAutoHuntSettings(db, { enabled: true, filter: { q: "no-such-release-zzz" } });
    const done = await orchestrator.snapshot();
    expect(done.counts.needSearch).toBe(0);
    expect(done.phase).toBe("done");
  });

  it("stays running while a scoped transfer is still in flight", async () => {
    saveAutoHuntSettings(db, { enabled: true, filter: {} });
    db.prepare("UPDATE releases SET status = 'downloaded'").run();
    expect((await orchestrator.snapshot()).phase).toBe("done");
    db.prepare("UPDATE releases SET status = 'queued' WHERE release_id = (SELECT MIN(release_id) FROM releases)").run();
    const inFlight = await orchestrator.snapshot();
    expect(inFlight.counts.transferring).toBe(1);
    expect(inFlight.phase).toBe("running");
  });

  const waitForReleaseStatus = async (releaseId: number, status: string): Promise<void> => {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as
        | { status: string }
        | undefined;
      if (row?.status === status) return;
      await sleep(25);
    }
    throw new Error(`release ${releaseId} did not reach status ${status}`);
  };

  it("onReleaseSearchSettled queues download best when a hunt finds candidates", async () => {
    saveAutoHuntSettings(db, { enabled: true, filter: {} });
    const row = db
      .prepare("SELECT release_id FROM releases WHERE status = 'not_searched' LIMIT 1")
      .get() as { release_id: number };
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    const bareRunner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      search: {
        client,
        searchTimeoutMs: 1000,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
      },
    });
    const started = bareRunner.start([row.release_id]);
    if (started.kind !== "started") throw new Error("expected hunt to start");
    await waitForReleaseStatus(row.release_id, "candidates_found");
    orchestrator.onReleaseSearchSettled(row.release_id, "candidates_found");
    await waitForReleaseStatus(row.release_id, "queued");
    expect(fake.enqueued.length).toBeGreaterThan(0);
  });

  it("maybeSweepDownloads picks up candidates that missed per-release auto queue", async () => {
    saveAutoHuntSettings(db, { enabled: true, filter: {} });
    const row = db
      .prepare("SELECT release_id FROM releases WHERE status = 'not_searched' LIMIT 1")
      .get() as { release_id: number };
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    const bareRunner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      search: {
        client,
        searchTimeoutMs: 1000,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
      },
    });
    const started = bareRunner.start([row.release_id]);
    if (started.kind !== "started") throw new Error("expected hunt to start");
    await waitForReleaseStatus(row.release_id, "candidates_found");
    orchestrator.maybeSweepDownloads();
    await waitForReleaseStatus(row.release_id, "queued");
    expect(fake.enqueued.length).toBeGreaterThan(0);
  });

  it("GET reports counts for the saved filter", async () => {
    const app = buildTestApp();
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/api/auto-hunt" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { counts: { needSearch: number }; enabled: boolean };
    expect(body.enabled).toBe(false);
    expect(body.counts.needSearch).toBeGreaterThan(0);
    await app.close();
  });
});
