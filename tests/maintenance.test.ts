import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { createBatchRunner } from "../src/batches/batch-runner.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import { readPendingWork } from "../src/maintenance/pending-work.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { albumFor, FAKE_API_KEY, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

const config: AppConfig = {
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  batchSize: 2,
  searchConcurrency: 1,
  searchTimeoutMs: 1000,
  slskd: null,
  downloadsDir: "",
  incompleteDir: "",
  libraryDir: "",
  discogs: null,
};

const insertRelease = (db: DatabaseSync, id: number, status: string): void => {
  db.prepare(
    `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, in_collection, created_at, updated_at)
     VALUES (?, 'X', 'A', 'a', 'Title', ?, 1, '2026-01-01', '2026-01-01')`,
  ).run(id, status);
};

describe("readPendingWork", () => {
  it("counts queued searches and downloads", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    insertRelease(db, 1, RELEASE_STATUS.search_queued);
    insertRelease(db, 2, RELEASE_STATUS.downloading);
    const snapshot = readPendingWork(db, { running: [], queued: [] }, true);
    expect(snapshot).toMatchObject({
      searchQueued: 1,
      searching: 0,
      downloadsDownloading: 1,
      autoHuntEnabled: false,
      slskdConfigured: true,
    });
  });
});

describe("maintenance API", () => {
  it("clears the search queue through the route", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    insertRelease(db, 1, RELEASE_STATUS.search_queued);

    let fake: FakeSlskd | null = null;
    try {
      fake = await startFakeSlskd({ respond: albumFor });
      const client = createSlskdClient({
        baseUrl: fake.baseUrl,
        apiKey: FAKE_API_KEY,
        requestTimeoutMs: 2000,
        rateLimitBackoffMs: 5,
      });
      const runner = createBatchRunner({
        db,
        batchSize: 2,
        concurrency: 1,
        search: { client, searchTimeoutMs: 1000, responseLimit: 10, fileLimit: 100, pollIntervalMs: 5 },
      });
      const app = buildApp(db, {
        config: { ...config, slskd: { baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY } },
        batchRunner: runner,
        telemetry: createMemoryTelemetry(),
      });
      await app.ready();

      const before = await app.inject({ method: "GET", url: "/api/maintenance/pending-work" });
      expect(before.json().searchQueued).toBe(1);

      const cleared = await app.inject({ method: "POST", url: "/api/maintenance/clear-search-queue" });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().flushedReleases).toBe(1);

      const row = db.prepare("SELECT status FROM releases WHERE release_id = 1").get() as { status: string };
      expect(row.status).toBe(RELEASE_STATUS.not_searched);
    } finally {
      fake?.close();
    }
  });
});
