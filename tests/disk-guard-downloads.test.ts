import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { GB_BYTES, type FreeSpaceReader } from "../src/downloads/disk-guard.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import { DownloadError } from "../src/downloads/queue-downloads.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { getReleaseDetail } from "../src/releases/release-detail.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { saveDiskSpaceSettings } from "../src/settings/disk-space-settings.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// A reader whose answer the test can change between calls, so one test can start with room and then fill the disk.
const createSwitchableReader = (freeBytes: number): { read: FreeSpaceReader; setFree: (bytes: number) => void } => {
  let current = freeBytes;
  return {
    read: () => ({ freeBytes: current, totalBytes: 1_000 * GB_BYTES }),
    setFree: (bytes) => {
      current = bytes;
    },
  };
};

describe("a full disk holds downloads back", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;
  let service: DownloadService;
  let telemetry: MemoryTelemetry;
  let reader: ReturnType<typeof createSwitchableReader>;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "disk-full-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir);
    // The library folder is created on the first album, but the guard lists it: it has to exist on disk.
    mkdirSync(libraryDir, { recursive: true });

    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });

    fake = await startFakeSlskd({ respond: albumFor, downloadsDir });
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    telemetry = createMemoryTelemetry();
    reader = createSwitchableReader(500 * GB_BYTES);
    service = createDownloadService({ db, client, telemetry, downloadsDir, libraryDir, freeSpace: reader.read });
    runner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      search: { client, searchTimeoutMs: 1_000, responseLimit: 100, fileLimit: 1_000, pollIntervalMs: 5 },
    });
  });

  afterEach(async () => {
    await fake.close();
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const firstRelease = (): number =>
    (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number })
      .release_id;

  const searchRelease = async (releaseId: number): Promise<void> => {
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("search did not start");
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const batch = runner.getBatch(started.batchId);
      if (batch && batch.state !== "running") return;
      await sleep(10);
    }
    throw new Error("search did not finish");
  };

  const firstCandidateId = (releaseId: number): number => {
    const detail = getReleaseDetail(db, releaseId, new Map());
    const candidate = detail?.candidates[0];
    if (candidate === undefined) throw new Error("no candidate");
    return candidate.id;
  };

  const releaseStatus = (releaseId: number): string =>
    (db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string }).status;

  it("refuses to queue with 507 and leaves the release untouched", async () => {
    const releaseId = firstRelease();
    await searchRelease(releaseId);
    const candidateId = firstCandidateId(releaseId);
    const before = releaseStatus(releaseId);
    const batchesBefore = fake.enqueued.length;

    reader.setFree(10 * GB_BYTES);
    await expect(service.queue(releaseId, { candidateId })).rejects.toBeInstanceOf(DownloadError);
    await expect(service.queue(releaseId, { candidateId })).rejects.toMatchObject({ status: 507 });

    // Nothing was dismantled: the release is in the state it was, and slskd was never asked.
    expect(releaseStatus(releaseId)).toBe(before);
    expect(fake.enqueued.length).toBe(batchesBefore);
    const rows = db.prepare("SELECT COUNT(*) AS n FROM downloads WHERE release_id = ?").get(releaseId) as { n: number };
    expect(rows.n).toBe(0);
  });

  it("queues normally once the disk has room again", async () => {
    const releaseId = firstRelease();
    await searchRelease(releaseId);
    const candidateId = firstCandidateId(releaseId);

    reader.setFree(10 * GB_BYTES);
    await expect(service.queue(releaseId, { candidateId })).rejects.toMatchObject({ status: 507 });

    reader.setFree(80 * GB_BYTES);
    const queued = await service.queue(releaseId, { candidateId });
    expect(queued.queued).toBeGreaterThan(0);
    expect(fake.enqueued.length).toBeGreaterThan(0);
  });

  it("refuses a retry on a full disk", async () => {
    const releaseId = firstRelease();
    await searchRelease(releaseId);
    const candidateId = firstCandidateId(releaseId);
    await service.queue(releaseId, { candidateId });
    // Make it look like a failed download the retry path would pick up.
    db.prepare("UPDATE downloads SET state = 'failed', error_message = 'test' WHERE release_id = ?").run(releaseId);
    db.prepare("UPDATE releases SET status = 'failed', failure_reason = 'download_error' WHERE release_id = ?").run(releaseId);

    reader.setFree(5 * GB_BYTES);
    await expect(service.retry(releaseId)).rejects.toMatchObject({ status: 507 });
  });

  it("lets a retry through when the guard is off, even on a full disk", async () => {
    const releaseId = firstRelease();
    await searchRelease(releaseId);
    const candidateId = firstCandidateId(releaseId);
    await service.queue(releaseId, { candidateId });
    db.prepare("UPDATE downloads SET state = 'failed', error_message = 'test' WHERE release_id = ?").run(releaseId);
    db.prepare("UPDATE releases SET status = 'failed', failure_reason = 'download_error' WHERE release_id = ?").run(releaseId);

    saveDiskSpaceSettings(db, { enabled: false });
    reader.setFree(5 * GB_BYTES);
    // Not blocked: the call may still do nothing useful, but it must not be refused by the guard.
    await expect(service.retry(releaseId)).resolves.toBeDefined();
  });

  it("exposes the report the settings screen and the tray read", async () => {
    reader.setFree(12 * GB_BYTES);
    const report = service.diskSpace();
    expect(report.ok).toBe(false);
    expect(report.minFreeGb).toBe(50);
    expect(report.tightest?.id).toBe("downloads");
  });

  it("does not let an unreadable folder block a download", async () => {
    const releaseId = firstRelease();
    await searchRelease(releaseId);
    const candidateId = firstCandidateId(releaseId);

    mkdirSync(libraryDir, { recursive: true });
    const blind = createDownloadService({
      db,
      client: createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 }),
      telemetry,
      downloadsDir,
      libraryDir,
      // A blind reader on the library path only — downloads must still queue (R14).
      freeSpace: (path) =>
        path.startsWith(libraryDir) ? null : { freeBytes: 500 * GB_BYTES, totalBytes: 1_000 * GB_BYTES },
    });
    const queued = await blind.queue(releaseId, { candidateId });
    expect(queued.queued).toBeGreaterThan(0);
  });

  it("logs one line per outage instead of one per poll", async () => {
    reader.setFree(1 * GB_BYTES);
    await service.pollOnce();
    await service.pollOnce();
    await service.pollOnce();
    const logged = db
      .prepare("SELECT COUNT(*) AS n FROM activity_log WHERE message LIKE 'Not started:%'")
      .get() as { n: number };
    expect(logged.n).toBe(1);

    // Room again: the next outage is allowed to log once more.
    reader.setFree(500 * GB_BYTES);
    await service.pollOnce();
    reader.setFree(1 * GB_BYTES);
    await service.pollOnce();
    const after = db
      .prepare("SELECT COUNT(*) AS n FROM activity_log WHERE message LIKE 'Not started:%'")
      .get() as { n: number };
    expect(after.n).toBe(2);
  });
});
