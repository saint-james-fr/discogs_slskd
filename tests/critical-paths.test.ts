import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import { GB_BYTES, type FreeSpaceReader } from "../src/downloads/disk-guard.ts";
import { parseCollectionCsv } from "../src/import/parse-collection-csv.ts";
import type { ListReleasesResult } from "../src/releases/list-releases.ts";
import type { ReleaseDetail } from "../src/releases/release-detail.ts";
import { safePathSegment } from "../src/library/library-path.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { albumFor, FAKE_API_KEY, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const RELEASES = parseCollectionCsv(fixtureText).records.length;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const baseConfig: AppConfig = {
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

type App = ReturnType<typeof buildApp>;

/**
 * End-to-end checks for the main user journey (import → list → search → download).
 * Kept in one file and run via `yarn test:critical` before commit. No Redis required
 * (memory telemetry only). If a check needs Redis, put it in its own file and add it to
 * REDIS_INTEGRATION_TESTS in vitest.config.ts — do not add Redis here.
 */
describe("critical paths", () => {
  describe("import and browse collection", () => {
    let db: DatabaseSync;
    let app: App;

    beforeEach(async () => {
      db = new DatabaseSync(":memory:");
      db.exec("PRAGMA foreign_keys = ON;");
      createSchema(db);
      app = buildApp(db, { config: baseConfig, telemetry: createMemoryTelemetry() });
      await app.ready();
    });

    afterEach(async () => {
      await app.close();
      db.close();
    });

    it("imports a CSV, lists releases, and answers health and inbox counts", async () => {
      const imported = await app.inject({
        method: "POST",
        url: "/api/imports",
        headers: { "content-type": "text/csv", "x-filename": "collection.csv" },
        payload: fixtureText,
      });
      expect(imported.statusCode).toBe(200);
      expect(imported.json()).toMatchObject({ recordsNew: RELEASES, recordsUpdated: 0 });

      const health = await app.inject({ method: "GET", url: "/api/health" });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toMatchObject({ ok: true });

      const list = await app.inject({ method: "GET", url: "/api/releases?limit=10" });
      expect(list.statusCode).toBe(200);
      const body = list.json<ListReleasesResult>();
      expect(body.total).toBe(RELEASES);
      expect(body.items).toHaveLength(10);
      expect(body.counts.not_searched).toBe(RELEASES);

      const inbox = await app.inject({ method: "GET", url: "/api/inbox/counts" });
      expect(inbox.statusCode).toBe(200);
      expect(inbox.json()).toMatchObject({ handling: 0, search_failed: 0, download_gave_up: 0 });

      const releaseId = body.items[0]?.releaseId ?? 0;
      const detail = await app.inject({ method: "GET", url: `/api/releases/${releaseId}` });
      expect(detail.statusCode).toBe(200);
      expect(detail.json<ReleaseDetail>().release.status).toBe("not_searched");
    });

    it("rejects an empty import without writing rows", async () => {
      const before = (db.prepare("SELECT COUNT(*) AS n FROM releases").get() as { n: number }).n;
      const response = await app.inject({
        method: "POST",
        url: "/api/imports",
        headers: { "content-type": "text/csv" },
        payload: "   ",
      });
      expect(response.statusCode).toBe(400);
      const after = (db.prepare("SELECT COUNT(*) AS n FROM releases").get() as { n: number }).n;
      expect(after).toBe(before);
    });
  });

  describe("search and download over HTTP", () => {
    let tmp: string;
    let downloadsDir: string;
    let libraryDir: string;
    let db: DatabaseSync;
    let fake: FakeSlskd;
    let runner: BatchRunner;
    let service: DownloadService;
    let telemetry: MemoryTelemetry;
    let app: App;

    beforeEach(async () => {
      tmp = mkdtempSync(join(tmpdir(), "critical-paths-"));
      downloadsDir = join(tmp, "downloads");
      libraryDir = join(tmp, "library");
      mkdirSync(downloadsDir);
    // The library folder is created on the first album, but the guard lists it: it has to exist on disk.
    mkdirSync(libraryDir, { recursive: true });

      db = new DatabaseSync(":memory:");
      db.exec("PRAGMA foreign_keys = ON;");
      createSchema(db);

      const imported = await (async () => {
        const stub = buildApp(db, { config: baseConfig, telemetry: createMemoryTelemetry() });
        await stub.ready();
        const response = await stub.inject({
          method: "POST",
          url: "/api/imports",
          headers: { "content-type": "text/csv" },
          payload: fixtureText,
        });
        await stub.close();
        return response;
      })();
      expect(imported.statusCode).toBe(200);

      fake = await startFakeSlskd({ respond: albumFor, downloadsDir });
      const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
      telemetry = createMemoryTelemetry();
      const freeSpace: FreeSpaceReader = () => ({ freeBytes: 500 * GB_BYTES, totalBytes: 1000 * GB_BYTES });
      service = createDownloadService({ db, client, telemetry, downloadsDir, libraryDir, freeSpace });
      runner = createBatchRunner({
        db,
        batchSize: 25,
        concurrency: 2,
        search: { client, searchTimeoutMs: 1000, responseLimit: 100, fileLimit: 1000, pollIntervalMs: 5 },
      });
      app = buildApp(db, {
        config: { ...baseConfig, downloadsDir, libraryDir },
        batchRunner: runner,
        downloadService: service,
        telemetry,
        freeSpace,
      });
      await app.ready();
    });

    afterEach(async () => {
      await app.close();
      await fake.close();
      db.close();
      rmSync(tmp, { recursive: true, force: true });
    });

    const firstReleaseId = (): number =>
      (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number })
        .release_id;

    const waitForBatch = async (batchId: string): Promise<void> => {
      for (let attempt = 0; attempt < 500; attempt += 1) {
        const response = await app.inject({ method: "GET", url: `/api/batches/${batchId}` });
        const batch = response.json() as { state: string };
        if (batch.state === "completed" || batch.state === "failed" || batch.state === "interrupted") return;
        await sleep(10);
      }
      throw new Error("batch did not finish");
    };

    it("searches one release, queues a candidate, and lands files in the library", async () => {
      const releaseId = firstReleaseId();
      const row = db
        .prepare("SELECT artist_normalized, title FROM releases WHERE release_id = ?")
        .get(releaseId) as { artist_normalized: string; title: string };

      const started = await app.inject({
        method: "POST",
        url: "/api/batches",
        payload: { releaseIds: [releaseId] },
      });
      expect(started.statusCode).toBe(202);
      const { batchId } = started.json() as { batchId: string };
      await waitForBatch(batchId);

      const detail = await app.inject({ method: "GET", url: `/api/releases/${releaseId}` });
      expect(detail.statusCode).toBe(200);
      const body = detail.json<ReleaseDetail>();
      expect(body.release.status).toBe("candidates_found");
      const [candidate] = body.candidates;
      expect(candidate?.files.length).toBeGreaterThan(0);

      const queued = await app.inject({
        method: "POST",
        url: `/api/releases/${releaseId}/queue`,
        payload: { candidateId: candidate?.id },
      });
      expect(queued.statusCode).toBe(202);
      expect(queued.json()).toEqual({ queued: candidate?.files.length, failed: 0 });

      await service.pollOnce();

      const after = await app.inject({ method: "GET", url: `/api/releases/${releaseId}` });
      expect(after.json<ReleaseDetail>().release.status).toBe("downloaded");

      const expectedFolder = join(libraryDir, safePathSegment(`${row.artist_normalized} - ${row.title}`));
      expect(existsSync(expectedFolder)).toBe(true);
      expect(readdirSync(expectedFolder).sort()).toEqual(["01 One.flac", "02 Two.flac", "03 Three.flac"]);
    });
  });
});
