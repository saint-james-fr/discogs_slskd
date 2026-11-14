import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createBulkWorkRunner, type BulkWorkRunner } from "../../src/bulk/bulk-work-runner.ts";
import { createBatchRunner, type BatchRunner } from "../../src/batches/batch-runner.ts";
import type { AppConfig } from "../../src/config.ts";
import { createSchema } from "../../src/db/schema.ts";
import { readStoredTracklist } from "../../src/discogs/tracklist-cache.ts";
import { GB_BYTES, type FreeSpaceReader } from "../../src/downloads/disk-guard.ts";
import { createDownloadService, type DownloadService } from "../../src/downloads/download-service.ts";
import type { DownloadDeps } from "../../src/downloads/deps.ts";
import { finishEscalationAfterSearch, queueEscalationSearch } from "../../src/downloads/post-retry-escalation.ts";
import { importCollection } from "../../src/import/upsert-releases.ts";
import { createSlskdClient } from "../../src/slskd/client.ts";
import { createFakeDiscogsClient } from "./fake-discogs.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./fake-slskd.ts";
import { createMemoryClock, type MemoryClock } from "./memory-clock.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./memory-telemetry.ts";

const FIXTURE_PATH = new URL("../fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export type RetryHarness = {
  tmp: string;
  downloadsDir: string;
  libraryDir: string;
  db: DatabaseSync;
  fake: FakeSlskd;
  runner: BatchRunner;
  downloads: DownloadService;
  bulkWork: BulkWorkRunner;
  discogs: ReturnType<typeof createFakeDiscogsClient>;
  clock: MemoryClock;
  telemetry: MemoryTelemetry;
  downloadDeps: DownloadDeps;
  config: AppConfig;
  freeSpace: FreeSpaceReader;
  firstReleaseId: () => number;
  releaseStatus: (releaseId: number) => string;
  storedTracklist: (releaseId: number) => ReturnType<typeof readStoredTracklist>;
  waitForSearch: (releaseId: number) => Promise<void>;
  searchRelease: (releaseId: number) => Promise<void>;
  failOneTrack: () => Promise<{ releaseId: number; failing: string }>;
  backdate: (releaseId: number, minutes: number) => void;
  drainBatchQueue: () => Promise<void>;
  teardown: () => Promise<void>;
};

// Production-shaped wiring: fake slskd, fake Discogs, escalation after search, bulk work with tracklist prefetch.
export const createRetryHarness = async (): Promise<RetryHarness> => {
  const tmp = mkdtempSync(join(tmpdir(), "retry-harness-"));
  const downloadsDir = join(tmp, "downloads");
  const libraryDir = join(tmp, "library");
  mkdirSync(downloadsDir);
  mkdirSync(libraryDir, { recursive: true });

  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  createSchema(db);
  importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });

  const fake = await startFakeSlskd({ respond: albumFor, downloadsDir });
  const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
  const telemetry = createMemoryTelemetry();
  const clock = createMemoryClock();
  const discogs = createFakeDiscogsClient();
  const freeSpace: FreeSpaceReader = () => ({ freeBytes: 500 * GB_BYTES, totalBytes: 1000 * GB_BYTES });
  const downloadDeps: DownloadDeps = { db, client, telemetry, downloadsDir, libraryDir, clock, freeSpace };

  let runner: BatchRunner;

  const downloads = createDownloadService(downloadDeps, {
    onAutoRetryExhausted: async (releaseId) => {
      await queueEscalationSearch(db, runner, releaseId, discogs);
    },
  });

  runner = createBatchRunner({
    db,
    batchSize: 25,
    concurrency: 2,
    search: {
      client,
      searchTimeoutMs: 1000,
      responseLimit: 100,
      fileLimit: 1000,
      pollIntervalMs: 5,
      afterReleaseSearch: (releaseId, status) => finishEscalationAfterSearch(downloadDeps, releaseId, status),
    },
  });

  const bulkWork = createBulkWorkRunner({
    db,
    downloads,
    batchRunner: runner,
    searchSummary: () => runner.summary(),
    paceMs: 0,
    discogsClient: discogs,
  });

  const config: AppConfig = {
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    batchSize: 25,
    searchConcurrency: 2,
    searchTimeoutMs: 1000,
    slskd: { baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY },
    downloadsDir,
    incompleteDir: join(tmp, "incomplete"),
    libraryDir,
    discogs: { username: "user", token: "token" },
  };

  const firstReleaseId = (): number =>
    (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number })
      .release_id;

  const releaseStatus = (releaseId: number): string =>
    (db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string }).status;

  const storedTracklist = (releaseId: number) => {
    const row = db.prepare("SELECT tracklist FROM releases WHERE release_id = ?").get(releaseId) as
      | { tracklist: string | null }
      | undefined;
    return readStoredTracklist(row?.tracklist ?? null);
  };

  const waitForSearch = async (releaseId: number): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const queue = runner.summary();
      if (
        !["search_queued", "searching"].includes(releaseStatus(releaseId)) &&
        queue.running === null &&
        queue.queued === 0
      ) {
        return;
      }
      await sleep(10);
    }
    throw new Error(`search did not finish for release ${releaseId}`);
  };

  const searchRelease = async (releaseId: number): Promise<void> => {
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("search did not start");
    await waitForSearch(releaseId);
  };

  const failOneTrack = async (): Promise<{ releaseId: number; failing: string }> => {
    const releaseId = firstReleaseId();
    await searchRelease(releaseId);
    const candidateId = (
      db.prepare("SELECT id FROM candidates WHERE release_id = ? ORDER BY id LIMIT 1").get(releaseId) as { id: number }
    ).id;
    const failing = (
      db
        .prepare("SELECT remote_filename FROM candidate_files WHERE candidate_id = ? ORDER BY id LIMIT 1 OFFSET 1")
        .get(candidateId) as { remote_filename: string }
    ).remote_filename;
    fake.failingFiles.add(failing);
    await downloads.queue(releaseId, { candidateId });
    await downloads.pollOnce();
    if (releaseStatus(releaseId) !== "failed") {
      throw new Error(`expected failed, got ${releaseStatus(releaseId)}`);
    }
    return { releaseId, failing };
  };

  const backdate = (releaseId: number, minutes: number): void => {
    const row = db
      .prepare("SELECT updated_at, auto_retried_at FROM releases WHERE release_id = ?")
      .get(releaseId) as { updated_at: string; auto_retried_at: string | null };
    const shift = (iso: string): string => new Date(Date.parse(iso) - minutes * 60_000).toISOString();
    db.prepare("UPDATE releases SET updated_at = ?, auto_retried_at = ? WHERE release_id = ?").run(
      shift(row.updated_at),
      row.auto_retried_at === null ? null : shift(row.auto_retried_at),
      releaseId,
    );
  };

  const drainBatchQueue = async (): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const queue = runner.summary();
      if (queue.running === null && queue.queued === 0) return;
      await sleep(10);
    }
  };

  const teardown = async (): Promise<void> => {
    await bulkWork.halt();
    await bulkWork.drainForTests();
    await drainBatchQueue();
    await runner.drain();
    await fake.close();
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  };

  return {
    tmp,
    downloadsDir,
    libraryDir,
    db,
    fake,
    runner,
    downloads,
    bulkWork,
    discogs,
    clock,
    telemetry,
    downloadDeps,
    config,
    freeSpace,
    firstReleaseId,
    releaseStatus,
    storedTracklist,
    waitForSearch,
    searchRelease,
    failOneTrack,
    backdate,
    drainBatchQueue,
    teardown,
  };
};
