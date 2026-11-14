import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { autoRetryDelayMs, repairAggressiveAutoRetryInterval } from "../src/downloads/auto-retry.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import type { DownloadDeps } from "../src/downloads/deps.ts";
import {
  finishEscalationAfterSearch,
  queueEscalationSearch,
  repairEscalationBlockers,
} from "../src/downloads/post-retry-escalation.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import {
  loadAutoRetrySettings,
  MAX_AUTO_RETRY_ATTEMPTS,
  saveAutoRetrySettings,
} from "../src/settings/auto-retry-settings.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryClock, type MemoryClock } from "./helpers/memory-clock.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("autoRetryDelayMs", () => {
  const settings = { enabled: true, minutes: 30, escalateOnExhaust: true, maxAttempts: 5 };

  it("starts at the setting and doubles per attempt", () => {
    expect([0, 1, 2, 3].map((count) => autoRetryDelayMs(settings, count) / 60_000)).toEqual([30, 60, 120, 240]);
  });

  it("stops doubling at the cap", () => {
    expect(autoRetryDelayMs(settings, 10) / 60_000).toBe(1_440);
  });
});

describe("auto-retry of failed downloads", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;
  let downloads: DownloadService;
  let telemetry: MemoryTelemetry;
  let clock: MemoryClock;
  let downloadDeps: DownloadDeps;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "auto-retry-test-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir);
    // Both folders must be readable: with no injected free-space reader the guard probes the real disk, and a
    // library path that does not exist is genuinely unreadable.
    mkdirSync(libraryDir, { recursive: true });

    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
    fake = await startFakeSlskd({ respond: albumFor, downloadsDir });
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    telemetry = createMemoryTelemetry();
    clock = createMemoryClock();
    downloadDeps = { db, client, telemetry, downloadsDir, libraryDir, clock };
    downloads = createDownloadService(downloadDeps, {
      onAutoRetryExhausted: async (releaseId) => {
        await queueEscalationSearch(db, runner, releaseId);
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

  const attemptsOf = (releaseId: number): number =>
    (
      db.prepare("SELECT auto_retry_count FROM releases WHERE release_id = ?").get(releaseId) as {
        auto_retry_count: number;
      }
    ).auto_retry_count;

  // Moves the release's clocks back, so a poll sees it as due without waiting. The attempt count is left alone.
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

  const searchRelease = async (releaseId: number): Promise<void> => {
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("search did not start");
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
    throw new Error("search did not finish");
  };

  // Queues the folder with its second track failing, so the release settles as failed.
  const failOneTrack = async (): Promise<{ releaseId: number; failing: string }> => {
    const releaseId = firstRelease();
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
    expect(releaseStatus(releaseId)).toBe("failed");
    return { releaseId, failing };
  };

  it("is on by default", () => {
    expect(loadAutoRetrySettings(db)).toEqual({ enabled: true, minutes: 30, escalateOnExhaust: true, maxAttempts: 5 });
  });

  it("re-sends only the failed files once the interval has passed", async () => {
    saveAutoRetrySettings(db, { enabled: true, minutes: 30 });
    const { releaseId, failing } = await failOneTrack();
    const batches = fake.enqueued.length;

    // Not due yet: the release failed a moment ago.
    await downloads.pollOnce();
    expect(fake.enqueued).toHaveLength(batches);

    fake.failingFiles.delete(failing);
    backdate(releaseId, 31);
    await downloads.pollOnce();

    expect(fake.enqueued).toHaveLength(batches + 1);
    expect(fake.enqueued[batches]?.files).toEqual([failing]);
    expect(releaseStatus(releaseId)).not.toBe("failed");
  });

  it("does not spend an attempt when every failed file waits on an offline skip", async () => {
    saveAutoRetrySettings(db, { enabled: true, minutes: 30 });
    const { releaseId } = await failOneTrack();
    const batches = fake.enqueued.length;

    // The peer is skipped as offline, so the automatic attempt has nowhere to send the file.
    await clock.skipPeer("peer-a", 60_000);
    backdate(releaseId, 31);
    await downloads.pollOnce();
    expect(releaseStatus(releaseId)).toBe("failed");
    expect(fake.enqueued).toHaveLength(batches);
    expect(attemptsOf(releaseId)).toBe(0);

    // Still no send while the skip holds, and still no attempt burned.
    await downloads.pollOnce();
    expect(fake.enqueued).toHaveLength(batches);
    expect(attemptsOf(releaseId)).toBe(0);
  });

  it("doubles the wait for each attempt, so a dead peer is asked less and less often", async () => {
    saveAutoRetrySettings(db, { enabled: true, minutes: 30 });
    const { releaseId } = await failOneTrack();
    const batches = fake.enqueued.length;

    backdate(releaseId, 31);
    await downloads.pollOnce();
    expect(fake.enqueued).toHaveLength(batches + 1);
    expect(attemptsOf(releaseId)).toBe(1);

    // The second attempt waits 60 min, not 30.
    backdate(releaseId, 31);
    await downloads.pollOnce();
    expect(fake.enqueued).toHaveLength(batches + 1);

    backdate(releaseId, 61);
    await downloads.pollOnce();
    expect(fake.enqueued).toHaveLength(batches + 2);
    expect(attemptsOf(releaseId)).toBe(2);
  });

  it("queues one more hunt when the cap is reached and escalation is on", async () => {
    saveAutoRetrySettings(db, { enabled: true, minutes: 30, escalateOnExhaust: true });
    const { releaseId } = await failOneTrack();
    db.prepare("UPDATE releases SET auto_retry_count = ?, auto_retried_at = updated_at WHERE release_id = ?").run(
      MAX_AUTO_RETRY_ATTEMPTS,
      releaseId,
    );
    backdate(releaseId, 5_000);
    await downloads.pollOnce();
    const row = db
      .prepare("SELECT escalation_pending FROM releases WHERE release_id = ?")
      .get(releaseId) as { escalation_pending: number };
    expect(row.escalation_pending).toBe(1);
    await sleep(50);
  });

  it("stops at the cap and says so in the activity log", async () => {
    saveAutoRetrySettings(db, { enabled: true, minutes: 30, escalateOnExhaust: false });
    const { releaseId } = await failOneTrack();
    const batches = fake.enqueued.length;

    db.prepare("UPDATE releases SET auto_retry_count = ?, auto_retried_at = updated_at WHERE release_id = ?").run(
      MAX_AUTO_RETRY_ATTEMPTS,
      releaseId,
    );
    backdate(releaseId, 5_000);
    await downloads.pollOnce();

    expect(fake.enqueued).toHaveLength(batches);
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM activity_log WHERE release_id = ? AND message LIKE 'Auto-retry stopped%'")
        .get(releaseId),
    ).toEqual({ n: 1 });

    // Polling again neither sends nor repeats the line.
    await downloads.pollOnce();
    expect(fake.enqueued).toHaveLength(batches);
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM activity_log WHERE release_id = ? AND message LIKE 'Auto-retry stopped%'")
        .get(releaseId),
    ).toEqual({ n: 1 });
  });

  it("a manual retry gives the release a fresh budget", async () => {
    saveAutoRetrySettings(db, { enabled: true, minutes: 30 });
    const { releaseId, failing } = await failOneTrack();

    db.prepare("UPDATE releases SET auto_retry_count = ? WHERE release_id = ?").run(MAX_AUTO_RETRY_ATTEMPTS + 1, releaseId);
    backdate(releaseId, 5_000);
    await downloads.pollOnce();
    expect(attemptsOf(releaseId)).toBe(MAX_AUTO_RETRY_ATTEMPTS + 1);

    fake.failingFiles.delete(failing);
    await downloads.retry(releaseId);

    expect(attemptsOf(releaseId)).toBe(0);
    await downloads.pollOnce();
    expect(releaseStatus(releaseId)).not.toBe("failed");
  });

  it("a download that finally succeeds clears the attempt count", async () => {
    saveAutoRetrySettings(db, { enabled: true, minutes: 30 });
    const { releaseId, failing } = await failOneTrack();

    // The automatic attempt sends it again, and this time the peer delivers.
    fake.failingFiles.delete(failing);
    backdate(releaseId, 31);
    await downloads.pollOnce();
    expect(attemptsOf(releaseId)).toBe(1);
    expect(releaseStatus(releaseId)).not.toBe("failed");

    await downloads.pollOnce();
    expect(releaseStatus(releaseId)).toBe("downloaded");
    expect(attemptsOf(releaseId)).toBe(0);
  });

  // The row shows the cause on one 176px line, so the stored message has to be the short cause and nothing else.
  it("stores the short cause when the hunt after retries finds nothing", async () => {
    saveAutoRetrySettings(db, { enabled: true, minutes: 30, escalateOnExhaust: true });
    const { releaseId } = await failOneTrack();
    db.prepare("UPDATE releases SET escalation_pending = 1 WHERE release_id = ?").run(releaseId);

    await finishEscalationAfterSearch(downloadDeps, releaseId, "no_good_match");

    const row = db
      .prepare("SELECT status, status_message, escalation_at FROM releases WHERE release_id = ?")
      .get(releaseId) as { status: string; status_message: string; escalation_at: string | null };
    expect(row.status).toBe("failed");
    expect(row.status_message).toBe("no source matched");
    expect(row.escalation_at).toBeNull();
    // The advice still exists, just where it is not clipped.
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM activity_log WHERE release_id = ? AND message LIKE '%lower the floor%'")
        .get(releaseId),
    ).toEqual({ n: 1 });
  });

  it("raises a too-short auto-retry interval on repair", () => {
    saveAutoRetrySettings(db, { minutes: 5 });
    expect(repairAggressiveAutoRetryInterval(db)).toBe(true);
    expect(loadAutoRetrySettings(db).minutes).toBe(15);
    expect(repairAggressiveAutoRetryInterval(db)).toBe(false);
  });

  it("clears a stale escalation lock when failed files remain", async () => {
    const { releaseId } = await failOneTrack();
    db.prepare("UPDATE releases SET escalation_at = ?, status = ? WHERE release_id = ?").run(
      new Date().toISOString(),
      "no_good_match",
      releaseId,
    );
    expect(repairEscalationBlockers(db)).toBe(1);
    const row = db
      .prepare("SELECT escalation_at FROM releases WHERE release_id = ?")
      .get(releaseId) as { escalation_at: string | null };
    expect(row.escalation_at).toBeNull();
  });
});
