import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import type { ListReleasesResult } from "../src/releases/list-releases.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { albumFor, FAKE_API_KEY, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");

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

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type App = ReturnType<typeof buildApp>;

describe("manual search from a failed release", () => {
  let db: DatabaseSync;
  let fake: FakeSlskd | null = null;
  let app: App;
  let runner: BatchRunner;
  const searchedTexts: string[] = [];

  beforeEach(async () => {
    searchedTexts.length = 0;
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
    fake = await startFakeSlskd({
      respond: (searchText) => {
        searchedTexts.push(searchText);
        return albumFor(searchText);
      },
    });
    runner = createBatchRunner({
      db,
      batchSize: config.batchSize,
      concurrency: config.searchConcurrency,
      search: {
        client: createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, requestTimeoutMs: 2000, rateLimitBackoffMs: 5 }),
        searchTimeoutMs: config.searchTimeoutMs,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
      },
    });
    app = buildApp(db, { config, batchRunner: runner, telemetry: createMemoryTelemetry() });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await fake?.close();
    fake = null;
    db.close();
  });

  const firstReleaseId = (): number =>
    (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number }).release_id;

  const waitForIdle = async (): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const queue = runner.summary();
      if (queue.running === null && queue.queued === 0) return;
      await sleep(10);
    }
    throw new Error("batch did not finish");
  };

  it("searches the exact text the user typed, trimmed", async () => {
    const releaseId = firstReleaseId();
    db.prepare("UPDATE releases SET status = 'failed', status_message = 'slskd unreachable' WHERE release_id = ?").run(releaseId);

    const response = await app.inject({
      method: "POST",
      url: `/api/releases/${releaseId}/search`,
      payload: { query: "  Kraftwerk   Radioactivity 1975  " },
    });
    expect(response.statusCode).toBe(202);
    await waitForIdle();

    expect(searchedTexts).toEqual(["Kraftwerk   Radioactivity 1975"]);
    const row = db.prepare("SELECT query FROM searches WHERE release_id = ? ORDER BY id DESC LIMIT 1").get(releaseId) as {
      query: string;
    };
    expect(row.query).toBe("Kraftwerk   Radioactivity 1975");
  });

  it("passes track mode through to the batch job for a typed release search", async () => {
    const releaseId = firstReleaseId();
    db.prepare("UPDATE releases SET status = 'failed', status_message = 'slskd unreachable' WHERE release_id = ?").run(releaseId);

    const response = await app.inject({
      method: "POST",
      url: `/api/releases/${releaseId}/search`,
      payload: { query: "artist one track", mode: "track" },
    });
    expect(response.statusCode).toBe(202);
    await waitForIdle();

    const mode = db
      .prepare("SELECT mode FROM batch_releases WHERE release_id = ? ORDER BY rowid DESC LIMIT 1")
      .get(releaseId) as { mode: string };
    expect(mode.mode).toBe("track");
  });

  it("shows the last searched terms on the release list, so the failed view can prefill them", async () => {
    const releaseId = firstReleaseId();
    db.prepare("UPDATE releases SET status = 'failed' WHERE release_id = ?").run(releaseId);
    await app.inject({ method: "POST", url: `/api/releases/${releaseId}/search`, payload: { query: "custom terms" } });
    await waitForIdle();

    // The search moved the release out of failed, so find it by its title instead.
    const { title } = db.prepare("SELECT title FROM releases WHERE release_id = ?").get(releaseId) as { title: string };
    const response = await app.inject({ method: "GET", url: `/api/releases?q=${encodeURIComponent(title)}&limit=500` });
    const body = response.json<ListReleasesResult>();
    const item = body.items.find((entry) => entry.releaseId === releaseId);
    expect(item?.lastSearchQuery).toBe("custom terms");
  });

  it("refuses an empty or overlong query", async () => {
    const releaseId = firstReleaseId();
    const empty = await app.inject({ method: "POST", url: `/api/releases/${releaseId}/search`, payload: { query: "   " } });
    expect(empty.statusCode).toBe(400);
    const long = await app.inject({
      method: "POST",
      url: `/api/releases/${releaseId}/search`,
      payload: { query: "x".repeat(201) },
    });
    expect(long.statusCode).toBe(400);
    const notText = await app.inject({ method: "POST", url: `/api/releases/${releaseId}/search`, payload: { query: 12 } });
    expect(notText.statusCode).toBe(400);
    expect(searchedTexts).toEqual([]);
  });

  it("refuses a manual search for a release that is already moving through the queue", async () => {
    const releaseId = firstReleaseId();
    db.prepare("UPDATE releases SET status = 'queued' WHERE release_id = ?").run(releaseId);

    const response = await app.inject({
      method: "POST",
      url: `/api/releases/${releaseId}/search`,
      payload: { query: "anything" },
    });
    expect(response.statusCode).toBe(400);
    expect(searchedTexts).toEqual([]);
  });
});
