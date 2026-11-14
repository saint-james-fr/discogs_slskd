import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { getReleaseDetail } from "../src/releases/release-detail.ts";
import { createSlskdClient, type SlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("enqueue recovery", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;
  let realClient: SlskdClient;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "enqueue-test-"));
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
    realClient = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    runner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      search: { client: realClient, searchTimeoutMs: 1000, responseLimit: 100, fileLimit: 1000, pollIntervalMs: 5 },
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

  const releaseStatus = (releaseId: number): string =>
    (db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string }).status;

  const downloadStates = (releaseId: number): string[] =>
    (
      db.prepare("SELECT state FROM downloads WHERE release_id = ? ORDER BY id").all(releaseId) as { state: string }[]
    ).map((row) => row.state);

  const searchRelease = async (releaseId: number): Promise<void> => {
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("search did not start");
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const status = releaseStatus(releaseId);
      const queue = runner.summary();
      if (status !== "search_queued" && status !== "searching" && queue.running === null && queue.queued === 0) return;
      await sleep(10);
    }
    throw new Error("search did not finish");
  };

  // A client whose enqueue fails in one of two ways, while the real slskd is still reached.
  const flakyClient = (mode: "accepted-then-timeout" | "transient-twice"): SlskdClient => {
    let calls = 0;
    return {
      ...realClient,
      enqueueBatch: async (request) => {
        calls += 1;
        if (mode === "transient-twice" && calls <= 2) throw new Error("socket hang up");
        const response = await realClient.enqueueBatch(request);
        if (mode === "accepted-then-timeout" && calls === 1) {
          // slskd took the batch, but our side gave up waiting for the answer.
          throw new Error("The operation was aborted due to timeout");
        }
        return response;
      },
    };
  };

  const serviceWith = (client: SlskdClient): DownloadService =>
    createDownloadService({ db, client, telemetry: createMemoryTelemetry(), downloadsDir, libraryDir });

  it("a request that timed out after slskd accepted it is not sent a second time", async () => {
    const release = firstRelease();
    await searchRelease(release);
    const candidate = getReleaseDetail(db, release, new Map())?.candidates[0];
    const service = serviceWith(flakyClient("accepted-then-timeout"));

    const result = await service.queue(release, { candidateId: candidate?.id ?? 0 });

    expect(result).toEqual({ queued: 3, failed: 0 });
    expect(fake.enqueued).toHaveLength(1);
    expect(downloadStates(release)).toEqual(["queued", "queued", "queued"]);
    expect(releaseStatus(release)).not.toBe("failed");
  });

  it("a transient enqueue failure is retried until slskd takes the batch", async () => {
    const release = firstRelease();
    await searchRelease(release);
    const candidate = getReleaseDetail(db, release, new Map())?.candidates[0];
    const service = serviceWith(flakyClient("transient-twice"));

    const result = await service.queue(release, { candidateId: candidate?.id ?? 0 });

    expect(result).toEqual({ queued: 3, failed: 0 });
    expect(fake.enqueued).toHaveLength(1);
  });

  it("retry adopts the files slskd still holds and sends again only the file slskd errored", async () => {
    const release = firstRelease();
    await searchRelease(release);
    const candidate = getReleaseDetail(db, release, new Map())?.candidates[0];
    const service = serviceWith(realClient);
    const [, errored] = candidate?.files ?? [];
    fake.failingFiles.add(errored?.remoteFilename ?? "");
    await service.queue(release, { candidateId: candidate?.id ?? 0 });
    await service.pollOnce();
    fake.failingFiles.clear();
    const sentBefore = fake.enqueued.length;

    const retried = await service.retry(release);

    expect(retried.failed).toBe(0);
    expect(fake.enqueued).toHaveLength(sentBefore + 1);
    expect(fake.enqueued[fake.enqueued.length - 1]?.files).toEqual([errored?.remoteFilename]);
    await service.pollOnce();
    expect(releaseStatus(release)).toBe("downloaded");
  });

  it("retry adopts a batch slskd already holds instead of queueing its files again", async () => {
    const release = firstRelease();
    await searchRelease(release);
    const candidate = getReleaseDetail(db, release, new Map())?.candidates[0];
    const service = serviceWith(realClient);
    await service.queue(release, { candidateId: candidate?.id ?? 0 });
    const sentBefore = fake.enqueued.length;

    // Our side wrongly recorded every file as failed, even though slskd holds the batch.
    db.prepare("UPDATE downloads SET state = 'failed', error_message = 'timed out' WHERE release_id = ?").run(release);
    db.prepare("UPDATE releases SET status = 'failed' WHERE release_id = ?").run(release);

    const retried = await service.retry(release);

    expect(retried.failed).toBe(0);
    expect(fake.enqueued).toHaveLength(sentBefore);
    await service.pollOnce();
    expect(releaseStatus(release)).toBe("downloaded");
  });
});
