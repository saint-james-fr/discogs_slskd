import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryClock, type MemoryClock } from "./helpers/memory-clock.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const HOUR_MS = 60 * 60_000;

describe("slskd link and offline skips", () => {
  let tmp: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let clock: MemoryClock;
  let telemetry: MemoryTelemetry;
  let service: DownloadService;
  let runner: BatchRunner;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "link-test-"));
    const downloadsDir = join(tmp, "downloads");
    const libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir);
    // The library folder is created on the first album, but the guard lists it: it has to exist on disk.
    mkdirSync(libraryDir, { recursive: true });

    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });

    fake = await startFakeSlskd({ respond: albumFor, downloadsDir });
    fake.peers.push("peer-b");
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    clock = createMemoryClock();
    telemetry = createMemoryTelemetry();
    service = createDownloadService({ db, client, telemetry, downloadsDir, libraryDir, clock });
    runner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      search: { client, searchTimeoutMs: 1000, responseLimit: 100, fileLimit: 1000, pollIntervalMs: 5, clock },
    });
  });

  afterEach(async () => {
    await fake.close();
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const firstRelease = (): number =>
    (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number }).release_id;

  const searchRelease = async (releaseId: number): Promise<void> => {
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("search did not start");
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const status = (db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string })
        .status;
      const queue = runner.summary();
      if (!["search_queued", "searching"].includes(status) && queue.running === null && queue.queued === 0) return;
      await sleep(10);
    }
    throw new Error("search did not finish");
  };

  const activityMessages = (): string[] =>
    (db.prepare("SELECT message FROM activity_log ORDER BY id").all() as { message: string }[]).map((row) => row.message);

  it("a link drop and recovery clears every offline skip and logs how many, with no downloads pending", async () => {
    await service.pollOnce();
    await clock.skipPeer("peer-a", HOUR_MS);
    await clock.skipPeer("peer-b", HOUR_MS);

    fake.serverLink.up = false;
    await service.pollOnce();
    expect(await clock.isSkipped("peer-a")).toBe(true);

    fake.serverLink.up = true;
    await service.pollOnce();
    expect(await clock.isSkipped("peer-a")).toBe(false);
    expect(await clock.isSkipped("peer-b")).toBe(false);
    expect(activityMessages()).toContain("slskd link is back. Cleared 2 offline skips.");
  });

  it("a login that dropped on slskd's side counts as the link being down", async () => {
    await service.pollOnce();
    await clock.skipPeer("peer-a", HOUR_MS);

    fake.serverLink.loggedIn = false;
    await service.pollOnce();
    expect(await clock.isSkipped("peer-a")).toBe(true);

    fake.serverLink.loggedIn = true;
    await service.pollOnce();
    expect(await clock.isSkipped("peer-a")).toBe(false);
  });

  it("the first answer after startup clears nothing, so skips kept across a restart survive", async () => {
    await clock.skipPeer("peer-a", HOUR_MS);

    await service.pollOnce();

    expect(await clock.isSkipped("peer-a")).toBe(true);
  });

  it("a download whose batch slskd no longer has does not count as the link being down", async () => {
    const release = firstRelease();
    await searchRelease(release);
    const peerA = (
      db.prepare("SELECT id FROM candidates WHERE release_id = ? AND peer_username = 'peer-a'").get(release) as {
        id: number;
      }
    ).id;
    await service.queue(release, { candidateId: peerA });
    db.prepare("UPDATE downloads SET slskd_batch_id = 'batch-slskd-forgot' WHERE release_id = ?").run(release);
    await clock.skipPeer("peer-b", HOUR_MS);

    await service.pollOnce();

    expect(await clock.isSkipped("peer-b")).toBe(true);
  });

  it("a clear that cannot reach Redis is retried on the next tick", async () => {
    await service.pollOnce();
    await clock.skipPeer("peer-a", HOUR_MS);
    fake.serverLink.up = false;
    await service.pollOnce();

    // The link is back, but Redis is down, so the clear fails and nothing is cleared.
    fake.serverLink.up = true;
    clock.down = true;
    await service.pollOnce();
    clock.down = false;
    expect(await clock.isSkipped("peer-a")).toBe(true);

    // Redis is back. The next tick still sees the link as having returned, and clears the skip.
    await service.pollOnce();
    expect(await clock.isSkipped("peer-a")).toBe(false);
  });
});
