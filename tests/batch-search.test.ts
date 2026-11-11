import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { createBatchRunner, recoverInterruptedWork, type BatchRunner } from "../src/batches/batch-runner.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema, type ReleaseStatus } from "../src/db/schema.ts";
import { listReleases } from "../src/releases/list-releases.ts";
import { latestCompletedSearchId } from "../src/search/latest-search.ts";
import { removeFromSearch } from "../src/search/remove-from-search.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { flacFor, startFakeSlskd, FAKE_API_KEY, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import type { SlskdFile } from "../src/slskd/types.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const API_KEY = FAKE_API_KEY;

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

describe("batch search against a fake slskd", () => {
  let db: DatabaseSync;
  let fake: FakeSlskd | null = null;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, {
      filename: "collection.csv",
      text: fixtureText,
      importedAt: "2026-10-20T20:00:00.000Z",
    });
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
        client: createSlskdClient({ baseUrl, apiKey: API_KEY, requestTimeoutMs: 2000, rateLimitBackoffMs: 5 }),
        searchTimeoutMs: config.searchTimeoutMs,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
      },
    });

  const waitForBatch = async (runner: BatchRunner, batchId: string) => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const batch = runner.getBatch(batchId);
      if (batch && (batch.state === "completed" || batch.state === "failed" || batch.state === "interrupted")) {
        return batch;
      }
      await sleep(10);
    }
    throw new Error("batch did not finish");
  };

  it("finds candidates, saves them, and marks releases candidates_found", async () => {
    fake = await startFakeSlskd({ respond: flacFor });
    const runner = makeRunner(fake.baseUrl);
    const releaseIds = pickReleaseIds(3);

    const started = runner.start(releaseIds);
    expect(started.kind).toBe("started");
    if (started.kind !== "started") return;

    const batch = await waitForBatch(runner, started.batchId);
    expect(batch).toMatchObject({ state: "completed", total: 3, completed: 3, failed: 0 });

    for (const releaseId of releaseIds) {
      const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string };
      expect(row.status).toBe("candidates_found");
    }

    const candidateCount = db.prepare("SELECT COUNT(*) AS n FROM candidates").get() as { n: number };
    expect(candidateCount.n).toBeGreaterThanOrEqual(3);

    const searchRows = db.prepare("SELECT state, batch_id FROM searches").all() as { state: string; batch_id: string }[];
    expect(searchRows).toHaveLength(3);
    expect(searchRows.every((row) => row.state === "completed" && row.batch_id === started.batchId)).toBe(true);
  });

  it("accepts files where slskd omits the null fields", async () => {
    fake = await startFakeSlskd({
      respond: (searchText) => [
        {
          // slskd leaves bitRate and friends out of the JSON for lossless files.
          filename: `Music\\${searchText}\\01 Track.flac`,
          size: 30_000_000,
          extension: "flac",
          isLocked: false,
        } as unknown as SlskdFile,
      ],
    });
    const runner = makeRunner(fake.baseUrl);
    const [releaseId = 0] = pickReleaseIds(1);
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("expected batch to start");

    const batch = await waitForBatch(runner, started.batchId);
    expect(batch).toMatchObject({ state: "completed", failed: 0 });
    const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string };
    expect(row.status).toBe("candidates_found");
  });

  it("retries a search start that slskd answers with 429", async () => {
    fake = await startFakeSlskd({ respond: flacFor, rateLimitedPosts: 2 });
    const runner = makeRunner(fake.baseUrl);
    const [releaseId = 0] = pickReleaseIds(1);
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("expected batch to start");

    const batch = await waitForBatch(runner, started.batchId);
    expect(batch).toMatchObject({ state: "completed", failed: 0 });
  });

  it("marks a release no_good_match when nothing matches", async () => {
    fake = await startFakeSlskd({ respond: () => [] });
    const runner = makeRunner(fake.baseUrl);
    const [releaseId = 0] = pickReleaseIds(1);
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("expected batch to start");

    await waitForBatch(runner, started.batchId);
    const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string };
    expect(row.status).toBe("no_good_match");
  });

  it("leaves releases searchable, not failed, when slskd cannot be reached", async () => {
    const runner = makeRunner("http://127.0.0.1:1");
    const releaseIds = pickReleaseIds(2);
    const started = runner.start(releaseIds);
    if (started.kind !== "started") throw new Error("expected batch to start");

    const batch = await waitForBatch(runner, started.batchId);
    // An unreachable engine means no search ran, so there is nothing to blame the releases for. They go back to
    // where the batch found them and the next run searches them properly.
    expect(batch).toMatchObject({ state: "interrupted", failed: 0 });
    const rows = db
      .prepare("SELECT status FROM releases WHERE release_id IN (?, ?)")
      .all(releaseIds[0] ?? 0, releaseIds[1] ?? 0) as { status: string }[];
    expect(rows.every((row) => row.status === "not_searched")).toBe(true);
  });

  it("queues a second batch behind the running one and runs it after", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 20 });
    const runner = makeRunner(fake.baseUrl, 1);
    const [first = 0, second = 0] = pickReleaseIds(2);
    const started = runner.start([first]);
    if (started.kind !== "started") throw new Error("expected batch to start");

    const queued = runner.start([second]);
    if (queued.kind !== "started") throw new Error("expected batch to queue");
    expect(queued.batchesAhead).toBe(1);

    const waiting = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(second) as { status: string };
    expect(waiting.status).toBe("search_queued");
    expect(runner.summary()).toMatchObject({ queued: 1, waitingReleases: 1 });

    // Already queued, so a repeat request is skipped rather than queued twice.
    expect(runner.start([second])).toEqual({
      kind: "nothing_eligible",
      skipped: [{ releaseId: second, reason: "status is search_queued" }],
    });

    expect(await waitForBatch(runner, started.batchId)).toMatchObject({ state: "completed" });
    expect(await waitForBatch(runner, queued.batchId)).toMatchObject({ state: "completed", total: 1 });
    expect(runner.summary()).toEqual({ running: null, queued: 0, waitingReleases: 0 });
  });

  it("runs batches side by side, sharing the search slots", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 20 });
    const runner = makeRunner(fake.baseUrl, 2);
    const releaseIds = pickReleaseIds(3);
    const started = releaseIds.map((releaseId) => runner.start([releaseId]));

    const statuses = releaseIds.map(
      (releaseId) => (db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string }).status,
    );
    expect(statuses).toEqual(["searching", "searching", "search_queued"]);
    expect(runner.summary()).toMatchObject({ queued: 1, waitingReleases: 1 });

    for (const result of started) {
      if (result.kind !== "started") throw new Error("expected batch to start");
      expect(await waitForBatch(runner, result.batchId)).toMatchObject({ state: "completed", failed: 0 });
    }
    expect(runner.summary()).toEqual({ running: null, queued: 0, waitingReleases: 0 });
  });

  const itemFor = (releaseId: number, status: ReleaseStatus) =>
    listReleases(db, { statuses: [status], limit: 10_000, offset: 0 }, new Map()).items.find(
      (item) => item.releaseId === releaseId,
    );

  it("removes a release with candidates from search, back to the collection, and hides its candidates", async () => {
    fake = await startFakeSlskd({ respond: flacFor });
    const runner = makeRunner(fake.baseUrl);
    const [releaseId = 0] = pickReleaseIds(1);
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("expected batch to start");
    await waitForBatch(runner, started.batchId);
    expect(itemFor(releaseId, "candidates_found")?.hasCandidates).toBe(true);

    expect(removeFromSearch(db, [releaseId])).toEqual({ removed: [releaseId], skipped: [] });

    const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string };
    expect(row.status).toBe("not_searched");
    expect(itemFor(releaseId, "not_searched")?.hasCandidates).toBe(false);
    const latest = latestCompletedSearchId(db, releaseId);
    expect(latest).toBeNull();
  });

  it("refuses to remove a release that is already past the search", () => {
    const [releaseId = 0] = pickReleaseIds(1);
    db.prepare("UPDATE releases SET status = 'downloaded' WHERE release_id = ?").run(releaseId);
    expect(removeFromSearch(db, [releaseId, 999_999_999])).toEqual({
      removed: [],
      skipped: [
        { releaseId, reason: "status is downloaded" },
        { releaseId: 999_999_999, reason: "not in the collection" },
      ],
    });
  });

  it("cancels a queued batch: its releases go back to the collection and are never searched", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 20 });
    const runner = makeRunner(fake.baseUrl, 1);
    const [first = 0, second = 0] = pickReleaseIds(2);
    const started = runner.start([first]);
    if (started.kind !== "started") throw new Error("expected batch to start");
    const queued = runner.start([second]);
    if (queued.kind !== "started") throw new Error("expected batch to queue");

    expect(runner.cancelBatch(queued.batchId)).toEqual({ kind: "cancelled", removed: 1 });
    expect(runner.getBatch(queued.batchId)?.state).toBe("cancelled");
    const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(second) as { status: string };
    expect(row.status).toBe("not_searched");

    expect(await waitForBatch(runner, started.batchId)).toMatchObject({ state: "completed", failed: 0 });
    await sleep(20);
    expect(runner.summary()).toEqual({ running: null, queued: 0, waitingReleases: 0 });
    expect(runner.getBatch(queued.batchId)?.state).toBe("cancelled");
    const searches = db.prepare("SELECT COUNT(*) AS n FROM searches WHERE release_id = ?").get(second) as { n: number };
    expect(searches.n).toBe(0);
    expect(runner.cancelBatch(queued.batchId)).toEqual({ kind: "not_queued", state: "cancelled" });
  });

  it("cancelAllQueuedBatches removes every batch still waiting for a slot", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 20 });
    const runner = makeRunner(fake.baseUrl, 1);
    const ids = pickReleaseIds(3);
    const running = runner.start([ids[0]!]);
    if (running.kind !== "started") throw new Error("expected batch to start");
    const queuedA = runner.start([ids[1]!]);
    const queuedB = runner.start([ids[2]!]);
    if (queuedA.kind !== "started" || queuedB.kind !== "started") throw new Error("expected batches to queue");

    expect(runner.cancelAllQueuedBatches()).toEqual({ cancelledBatches: 2, removedReleases: 2 });
    expect(runner.describeQueue().queued).toHaveLength(0);

    expect(await waitForBatch(runner, running.batchId)).toMatchObject({ state: "completed", failed: 0 });
  });

  it("flushSearchQueue returns waiting and in-flight search releases to the collection", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 100_000 });
    const runner = makeRunner(fake.baseUrl, 1);
    const [first = 0, second = 0] = pickReleaseIds(2);
    const started = runner.start([first, second]);
    if (started.kind !== "started") throw new Error("expected batch to start");
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(first) as { status: string };
      if (row.status === "searching") break;
      await sleep(10);
    }

    expect(runner.flushSearchQueue().flushedReleases).toBe(2);
    expect(runner.summary().waitingReleases).toBe(0);
    expect(await waitForBatch(runner, started.batchId)).toMatchObject({ state: "completed", failed: 0 });
  });

  // Cancelling a queued batch must put its releases back where the batch found them. Resetting everything to
  // not_searched loses the fact that a no_good_match release was searched and found nothing, which is what puts
  // it back in the Searched, no match lane — a bulk re-hunt cancelled halfway used to empty that lane.
  it("puts a cancelled batch's releases back to the status they had before it", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 20 });
    const runner = makeRunner(fake.baseUrl, 1);
    const [blocker = 0, noMatch = 0, neverSearched = 0, alreadyFailed = 0] = pickReleaseIds(4);
    const setStatus = db.prepare("UPDATE releases SET status = ? WHERE release_id = ?");
    setStatus.run("no_good_match", noMatch);
    setStatus.run("not_searched", neverSearched);
    setStatus.run("failed", alreadyFailed);

    const running = runner.start([blocker]);
    if (running.kind !== "started") throw new Error("expected batch to start");
    const queued = runner.start([noMatch, neverSearched, alreadyFailed]);
    if (queued.kind !== "started") throw new Error("expected batch to queue");

    expect(runner.cancelBatch(queued.batchId)).toEqual({ kind: "cancelled", removed: 3 });
    const statusOf = (releaseId: number): string =>
      (db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string }).status;
    expect(statusOf(noMatch)).toBe("no_good_match");
    expect(statusOf(neverSearched)).toBe("not_searched");
    expect(statusOf(alreadyFailed)).toBe("failed");
    await waitForBatch(runner, running.batchId);
  });

  it("leaves a release alone when it moved on before its queued batch was cancelled", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 20 });
    const runner = makeRunner(fake.baseUrl, 1);
    const [blocker = 0, movedOn = 0] = pickReleaseIds(2);
    const running = runner.start([blocker]);
    if (running.kind !== "started") throw new Error("expected batch to start");
    const queued = runner.start([movedOn]);
    if (queued.kind !== "started") throw new Error("expected batch to queue");

    // Something else took it out of the queue in the meantime; the cancel must not undo that.
    db.prepare("UPDATE releases SET status = 'downloaded' WHERE release_id = ?").run(movedOn);
    expect(runner.cancelBatch(queued.batchId)).toEqual({ kind: "cancelled", removed: 0 });
    const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(movedOn) as { status: string };
    expect(row.status).toBe("downloaded");
    await waitForBatch(runner, running.batchId);
  });

  it("does not cancel a batch that already started searching", async () => {    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 20 });
    const runner = makeRunner(fake.baseUrl, 1);
    const [releaseId = 0] = pickReleaseIds(1);
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("expected batch to start");
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (runner.getBatch(started.batchId)?.state === "running") break;
      await sleep(10);
    }

    expect(runner.cancelBatch(started.batchId)).toEqual({ kind: "not_queued", state: "running" });
    expect(runner.cancelBatch("no-such-batch")).toEqual({ kind: "not_found" });
    expect(await waitForBatch(runner, started.batchId)).toMatchObject({ state: "completed", failed: 0 });
  });

  it("skips a queued release that was removed from search before its turn", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 20 });
    const runner = makeRunner(fake.baseUrl, 1);
    const [first = 0, second = 0] = pickReleaseIds(2);
    const started = runner.start([first]);
    if (started.kind !== "started") throw new Error("expected batch to start");
    const queued = runner.start([second]);
    if (queued.kind !== "started") throw new Error("expected batch to queue");

    expect(removeFromSearch(db, [second]).removed).toEqual([second]);

    await waitForBatch(runner, started.batchId);
    expect(await waitForBatch(runner, queued.batchId)).toMatchObject({ state: "completed", total: 1, completed: 1, failed: 0 });
    const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(second) as { status: string };
    expect(row.status).toBe("not_searched");
    const searches = db.prepare("SELECT COUNT(*) AS n FROM searches WHERE release_id = ?").get(second) as { n: number };
    expect(searches.n).toBe(0);
  });

  it("stops a running search when it is removed and keeps its results out of the collection", async () => {
    fake = await startFakeSlskd({ respond: flacFor, pendingPolls: 100_000 });
    const runner = makeRunner(fake.baseUrl);
    const [releaseId = 0] = pickReleaseIds(1);
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("expected batch to start");
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string };
      if (row.status === "searching") break;
      await sleep(10);
    }

    expect(removeFromSearch(db, [releaseId]).removed).toEqual([releaseId]);

    expect(await waitForBatch(runner, started.batchId)).toMatchObject({ state: "completed", failed: 0 });
    const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string };
    expect(row.status).toBe("not_searched");
    const search = db.prepare("SELECT state FROM searches WHERE release_id = ?").get(releaseId) as { state: string };
    expect(search.state).toBe("removed");
    const candidates = db.prepare("SELECT COUNT(*) AS n FROM candidates WHERE release_id = ?").get(releaseId) as { n: number };
    expect(candidates.n).toBe(0);
  });

  it("answers the remove route with 400 for a bad body", async () => {
    const app = buildApp(db, { config, batchRunner: null, telemetry: createMemoryTelemetry() });
    await app.ready();
    const response = await app.inject({ method: "POST", url: "/api/search/remove", payload: { releaseIds: [] } });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("skips releases that are not searchable and reports them", () => {
    const runner = makeRunner("http://127.0.0.1:1");
    const unknown = runner.start([999_999_999]);
    expect(unknown).toEqual({
      kind: "nothing_eligible",
      skipped: [{ releaseId: 999_999_999, reason: "not in the collection" }],
    });

    const [releaseId = 0] = pickReleaseIds(1);
    db.prepare("UPDATE releases SET status = 'downloaded' WHERE release_id = ?").run(releaseId);
    const downloaded = runner.start([releaseId]);
    expect(downloaded).toEqual({
      kind: "nothing_eligible",
      skipped: [{ releaseId, reason: "status is downloaded" }],
    });
  });

  it("resumes the queue after a restart: the search in flight starts over, the waiting ones run", async () => {
    fake = await startFakeSlskd({ respond: flacFor });
    const [mid = 0, waiting = 0, manual = 0] = pickReleaseIds(3);
    // What a crash leaves behind: one search in flight, two waiting in an open batch, one with a manual query.
    db.prepare("INSERT INTO batches (id, state, total, completed, failed, created_at) VALUES ('crashed', 'running', 3, 0, 0, '2026-10-20T00:00:00.000Z')").run();
    const addRelease = db.prepare("INSERT INTO batch_releases (batch_id, release_id, query) VALUES ('crashed', ?, ?)");
    addRelease.run(mid, null);
    addRelease.run(waiting, null);
    addRelease.run(manual, "custom query");
    db.prepare("UPDATE releases SET status = 'searching' WHERE release_id = ?").run(mid);
    db.prepare("UPDATE releases SET status = 'search_queued' WHERE release_id IN (?, ?)").run(waiting, manual);

    recoverInterruptedWork(db);
    const runner = makeRunner(fake.baseUrl);
    expect(runner.resume()).toBe(1);

    expect(await waitForBatch(runner, "crashed")).toMatchObject({ state: "completed", failed: 0 });
    for (const releaseId of [mid, waiting]) {
      const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string };
      expect(row.status).toBe("candidates_found");
    }
    // The fake answers with the query as the folder name, so "custom query" matches: a manual search is judged by the
    // words it was given, which are the words Soulseek was asked for. The point here is that it was searched with them.
    const manualRow = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(manual) as { status: string };
    expect(manualRow.status).toBe("candidates_found");
    const query = db.prepare("SELECT query FROM searches WHERE release_id = ?").get(manual) as { query: string };
    expect(query.query).toBe("custom query");
  });

  it("fails a waiting search that no open batch can resume, and completes a batch with nothing left", async () => {
    const [releaseId = 0] = pickReleaseIds(1);
    db.prepare("UPDATE releases SET status = 'search_queued' WHERE release_id = ?").run(releaseId);
    db.prepare(
      "INSERT INTO batches (id, state, total, completed, failed, created_at) VALUES ('old', 'running', 1, 0, 0, '2026-10-20T00:00:00.000Z')",
    ).run();

    recoverInterruptedWork(db);

    const row = db.prepare("SELECT status, status_message FROM releases WHERE release_id = ?").get(releaseId) as {
      status: string;
      status_message: string;
    };
    expect(row.status).toBe("failed");
    expect(row.status_message).toContain("restart");

    const runner = makeRunner("http://127.0.0.1:1");
    expect(runner.resume()).toBe(0);
    const app = buildApp(db, { config, batchRunner: runner, telemetry: createMemoryTelemetry() });
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/api/batches/old" });
    expect(response.json()).toMatchObject({ id: "old", state: "completed" });
    await app.close();
  });

  it("answers the batch cancel route with 404 for an unknown batch", async () => {
    const app = buildApp(db, { config, batchRunner: makeRunner("http://127.0.0.1:1"), telemetry: createMemoryTelemetry() });
    await app.ready();
    const response = await app.inject({ method: "POST", url: "/api/batches/no-such-batch/cancel" });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("returns 503 for batch routes when slskd is not configured", async () => {
    const app = buildApp(db, { config, batchRunner: null, telemetry: createMemoryTelemetry() });
    await app.ready();
    const response = await app.inject({
      method: "POST",
      url: "/api/batches",
      payload: { releaseIds: [1] },
    });
    expect(response.statusCode).toBe(503);
    await app.close();
  });

  it("validates the request body", async () => {
    const app = buildApp(db, { config, batchRunner: makeRunner("http://127.0.0.1:1"), telemetry: createMemoryTelemetry() });
    await app.ready();
    const response = await app.inject({
      method: "POST",
      url: "/api/batches",
      payload: { releaseIds: ["abc"] },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  describe("POST /api/batches with a filter", () => {
    // A runner stand-in that records the ids it was asked to search, without touching slskd.
    const recordingRunner = (): { runner: BatchRunner; started: number[][] } => {
      const started: number[][] = [];
      const runner = {
        start: (ids: number[]) => {
          started.push(ids);
          return {
            kind: "started" as const,
            batchId: "batch-1",
            accepted: ids.map((releaseId) => ({ releaseId })),
            skipped: [],
            batchesAhead: 0,
          };
        },
      } as unknown as BatchRunner;
      return { runner, started };
    };

    // R24, AE6: the server resolves the whole matching set, not the visible page.
    it("queues every release matching the filter", async () => {
      const { runner, started } = recordingRunner();
      const app = buildApp(db, { config, batchRunner: runner, telemetry: createMemoryTelemetry() });
      await app.ready();

      // One letter keeps the set under the 2,000 cap while still being far more than one page. Seeded here rather
      // than relying on the fixture's size, so trimming the fixture cannot silently make this a one-page test.
      const insert = db.prepare(
        `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at)
         VALUES (?, 'Z', 'Zed', 'Zed', 'Seed', 'not_searched', '2026-01-01', '2026-01-01')`,
      );
      for (let id = 800_000; id < 800_200; id += 1) insert.run(id);

      // One letter keeps the set under the 2,000 cap while still being far more than one page.
      const matched = (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM releases WHERE status = 'not_searched' AND UPPER(SUBSTR(artist_normalized, 1, 1)) = 'Z'",
          )
          .get() as { n: number }
      ).n;
      const response = await app.inject({
        method: "POST",
        url: "/api/batches",
        payload: { filter: { statuses: ["not_searched"], letter: "Z" } },
      });

      expect(response.statusCode).toBe(202);
      expect(started[0]).toHaveLength(matched);
      // More than a page (100), which is the point: the browser could only have selected 100.
      expect(matched).toBeGreaterThan(100);
      await app.close();
    });

    // R26: the filter narrows it, so a search term is honoured rather than the whole collection.
    it("honours the search term and the status", async () => {
      const { runner, started } = recordingRunner();
      const app = buildApp(db, { config, batchRunner: runner, telemetry: createMemoryTelemetry() });
      await app.ready();

      await app.inject({
        method: "POST",
        url: "/api/batches",
        payload: { filter: { statuses: ["not_searched"], q: "EES008" } },
      });

      expect(started[0]).toEqual([5617147]);
      await app.close();
    });

    it("chunks a filter that matches more than the per-start limit", async () => {
      const { runner, started } = recordingRunner();
      const app = buildApp(db, { config, batchRunner: runner, telemetry: createMemoryTelemetry() });
      await app.ready();

      // Every release is not_searched at import, so make the collection exceed the cap by inserting rows.
      const insert = db.prepare(
        `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at)
         VALUES (?, 'X', 'Seed', 'Seed', 'Seed', 'not_searched', '2026-01-01', '2026-01-01')`,
      );
      const cap = (
        db.prepare("SELECT COUNT(*) AS n FROM releases WHERE status = 'not_searched'").get() as { n: number }
      ).n;
      for (let id = 900_000; id < 900_000 + Math.max(10, 2_001 - cap); id += 1) insert.run(id);

      const matched = (
        db.prepare("SELECT COUNT(*) AS n FROM releases WHERE status = 'not_searched'").get() as { n: number }
      ).n;

      const response = await app.inject({
        method: "POST",
        url: "/api/batches",
        payload: { filter: { statuses: ["not_searched"] } },
      });

      expect(response.statusCode).toBe(202);
      expect(started.length).toBeGreaterThan(1);
      expect(started.every((chunk) => chunk.length <= 2000)).toBe(true);
      expect(started.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(matched);
      await app.close();
    });

    it("rejects a filter with no matches and a malformed filter", async () => {
      const { runner } = recordingRunner();
      const app = buildApp(db, { config, batchRunner: runner, telemetry: createMemoryTelemetry() });
      await app.ready();

      const empty = await app.inject({
        method: "POST",
        url: "/api/batches",
        payload: { filter: { q: "nothing matches this at all" } },
      });
      expect(empty.statusCode).toBe(400);

      const malformed = await app.inject({
        method: "POST",
        url: "/api/batches",
        payload: { filter: { status: "not_a_status" } },
      });
      expect(malformed.statusCode).toBe(400);
      await app.close();
    });

    // The old shape keeps working unchanged.
    it("still accepts releaseIds", async () => {
      const { runner, started } = recordingRunner();
      const app = buildApp(db, { config, batchRunner: runner, telemetry: createMemoryTelemetry() });
      await app.ready();

      await app.inject({ method: "POST", url: "/api/batches", payload: { releaseIds: [1, 2] } });
      expect(started[0]).toEqual([1, 2]);
      await app.close();
    });
  });
});
