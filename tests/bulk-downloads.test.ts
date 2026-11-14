import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { createBulkWorkRunner, type BulkWorkRunner } from "../src/bulk/bulk-work-runner.ts";
import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { queueBestCandidates, retryReleases } from "../src/downloads/bulk-downloads.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { getReleaseDetail } from "../src/releases/release-detail.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryClock } from "./helpers/memory-clock.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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

describe("bulk download actions", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;
  let bulkWork: BulkWorkRunner;
  let service: DownloadService;
  let telemetry: MemoryTelemetry;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "bulk-test-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir);
    // The library folder is created on the first finished album, but its parent must exist: the reachability probe
    // lists the volume, and a path whose parent is missing is genuinely unreadable.
    mkdirSync(libraryDir, { recursive: true });

    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });

    fake = await startFakeSlskd({ respond: albumFor, downloadsDir });
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    telemetry = createMemoryTelemetry();
    service = createDownloadService({ db, client, telemetry, downloadsDir, libraryDir });
    runner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      search: { client, searchTimeoutMs: 1000, responseLimit: 100, fileLimit: 1000, pollIntervalMs: 5 },
    });
    bulkWork = createBulkWorkRunner({
      db,
      downloads: service,
      batchRunner: runner,
      searchSummary: () => runner.summary(),
      paceMs: 0,
    });
  });

  afterEach(async () => {
    // Both runners write: the bulk runner's tick and the batch runner's fire-and-forget search. Closing the
    // database before they settle is what produced the intermittent "database is not open" errors.
    await bulkWork.halt();
    await runner.drain();
    await fake.close();
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const releaseIdsInOrder = (count: number): number[] =>
    (
      db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT ?").all(count) as { release_id: number }[]
    ).map((row) => row.release_id);

  const releaseStatus = (releaseId: number): string =>
    (db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string }).status;

  const candidatesOf = (releaseId: number) => getReleaseDetail(db, releaseId, new Map())?.candidates ?? [];

  // Waits until the release has left the search and the batch has written its own completion, so no write lands after the test closes the database.
  const waitForSearch = async (releaseId: number): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const status = releaseStatus(releaseId);
      const queue = runner.summary();
      if (status !== "search_queued" && status !== "searching" && queue.running === null && queue.queued === 0) return;
      await sleep(10);
    }
    throw new Error("search did not finish");
  };

  // Runs a search and waits for it to finish, so the release ends with candidates or a failed status.
  const searchRelease = async (releaseId: number): Promise<void> => {
    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("search did not start");
    await waitForSearch(releaseId);
  };

  it("download best sends the rank-1 candidate of each release that has candidates, and nothing else", async () => {
    fake.peers.push("peer-b");
    const [withCandidates = 0, alsoWithCandidates = 0, untouched = 0] = releaseIdsInOrder(3);
    await searchRelease(withCandidates);
    await searchRelease(alsoWithCandidates);

    // Give peer-b the higher match score on the first release, so it ranks first there.
    db.prepare("UPDATE candidates SET score = 9 WHERE release_id = ? AND peer_username = 'peer-b'").run(withCandidates);
    const expectedSecond = candidatesOf(alsoWithCandidates)[0]?.username;

    const result = await queueBestCandidates(db, service);

    expect(result).toEqual({ queued: 2, belowFloor: 0, contested: [], skipped: [] });
    expect(fake.enqueued.map((batch) => batch.username)).toEqual(["peer-b", expectedSecond]);
    expect(fake.enqueued.every((batch) => batch.files.length === 3)).toBe(true);
    expect(releaseStatus(withCandidates)).toBe("queued");
    expect(releaseStatus(alsoWithCandidates)).toBe("queued");
    expect(releaseStatus(untouched)).toBe("not_searched");
  });

  it("download best skips a top-ranked peer that is skipped as offline, and sends the next source", async () => {
    fake.peers.push("peer-b");
    const clock = createMemoryClock();
    const withClock = createDownloadService({
      db,
      client: createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 }),
      telemetry,
      downloadsDir,
      libraryDir,
      clock,
    });
    const [release = 0] = releaseIdsInOrder(1);
    await searchRelease(release);
    db.prepare("UPDATE candidates SET score = 9 WHERE release_id = ? AND peer_username = 'peer-b'").run(release);
    await clock.skipPeer("peer-b", 60 * 60_000);

    const result = await queueBestCandidates(db, withClock, [release]);

    expect(result).toEqual({ queued: 1, belowFloor: 0, contested: [], skipped: [] });
    expect(fake.enqueued.map((batch) => batch.username)).toEqual(["peer-a"]);
  });

  it("download best reports a release whose every source is skipped, with the return time", async () => {
    fake.peers.push("peer-b");
    const clock = createMemoryClock();
    const withClock = createDownloadService({
      db,
      client: createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 }),
      telemetry,
      downloadsDir,
      libraryDir,
      clock,
    });
    const [release = 0] = releaseIdsInOrder(1);
    await searchRelease(release);
    await clock.skipPeer("peer-a", 60 * 60_000);
    await clock.skipPeer("peer-b", 60 * 60_000);

    const result = await queueBestCandidates(db, withClock, [release]);

    expect(result.queued).toBe(0);
    expect(result.skipped).toEqual([
      { releaseId: release, reason: "Every source is skipped as offline. The first returns in 60 min." },
    ]);
    expect(fake.enqueued).toEqual([]);
  });

  it("download best leaves a release whose best candidate is below the floor in the list, and sends the rest", async () => {
    const [lowRelease = 0, goodRelease = 0] = releaseIdsInOrder(2);
    await searchRelease(lowRelease);
    await searchRelease(goodRelease);
    // A floor of FLAC, with the low release only offering 320 kbps.
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality_floor', 'flac')").run();
    db.prepare("UPDATE candidates SET quality_tier = 'mp3_320' WHERE release_id = ?").run(lowRelease);

    const result = await queueBestCandidates(db, service, [lowRelease, goodRelease]);

    expect(result).toEqual({ queued: 1, belowFloor: 1, contested: [], skipped: [] });
    expect(releaseStatus(lowRelease)).toBe("candidates_found");
    expect(releaseStatus(goodRelease)).toBe("queued");
    expect(fake.enqueued).toHaveLength(1);
  });

  it("download best with release ids sends only those releases, and skips one not waiting with candidates", async () => {
    const [withCandidates = 0, alsoWithCandidates = 0] = releaseIdsInOrder(2);
    await searchRelease(withCandidates);
    await searchRelease(alsoWithCandidates);

    const result = await queueBestCandidates(db, service, [withCandidates, 999999]);

    expect(result.queued).toBe(1);
    expect(result.skipped).toEqual([{ releaseId: 999999, reason: "Not waiting with candidates." }]);
    expect(fake.enqueued).toHaveLength(1);
    expect(releaseStatus(withCandidates)).toBe("queued");
    expect(releaseStatus(alsoWithCandidates)).toBe("candidates_found");
  });

  it("download best reports a release with no candidates in its latest search as skipped", async () => {
    const [release = 0] = releaseIdsInOrder(1);
    db.prepare("UPDATE releases SET status = 'candidates_found' WHERE release_id = ?").run(release);

    const result = await queueBestCandidates(db, service);

    expect(result.queued).toBe(0);
    expect(result.skipped).toEqual([{ releaseId: release, reason: "No candidates in the latest search." }]);
    expect(fake.enqueued).toEqual([]);
  });

  it("retry re-queues only the failed files of a download error, and searches again the search errors and no good match releases", async () => {
    const [downloadFailed = 0, searchFailed = 0, noGoodMatch = 0] = releaseIdsInOrder(5).slice(2);
    await searchRelease(downloadFailed);
    const [candidate] = candidatesOf(downloadFailed);
    const [, second] = candidate?.files ?? [];
    fake.failingFiles.add(second?.remoteFilename ?? "");
    await service.queue(downloadFailed, { candidateId: candidate?.id ?? 0 });
    await service.pollOnce();
    expect(releaseStatus(downloadFailed)).toBe("failed");
    fake.failingFiles.clear();

    db.prepare(
      "UPDATE releases SET status = 'failed', status_message = 'The search stopped unexpectedly.' WHERE release_id = ?",
    ).run(searchFailed);
    db.prepare("UPDATE releases SET status = 'no_good_match' WHERE release_id = ?").run(noGoodMatch);

    const result = await retryReleases(db, service, runner, [downloadFailed, searchFailed, noGoodMatch]);

    expect(result).toEqual({ redownloading: 1, searching: 2, skipped: [] });
    expect(fake.enqueued[fake.enqueued.length - 1]?.files).toEqual([second?.remoteFilename]);
    // slskd may already report the transfer as downloading, so either active status is correct.
    expect(["queued", "downloading"]).toContain(releaseStatus(downloadFailed));

    await waitForSearch(searchFailed);
    await waitForSearch(noGoodMatch);
    expect(releaseStatus(searchFailed)).toBe("candidates_found");
    expect(releaseStatus(noGoodMatch)).toBe("candidates_found");
  });

  it("retry sends a failed move back through retry instead of searching again", async () => {
    const [release = 0] = releaseIdsInOrder(1);
    await searchRelease(release);
    const [candidate] = candidatesOf(release);
    const [file] = candidate?.files ?? [];
    // Every file finished and is on disk, but the release was marked failed when moving them into the library.
    const staged = join(downloadsDir, "staged.mp3");
    writeFileSync(staged, "audio");
    db.prepare(
      "INSERT INTO downloads (release_id, candidate_file_id, state, staging_dir, local_path, updated_at) VALUES (?, ?, 'completed', ?, ?, '2026-10-20T00:00:00.000Z')",
    ).run(release, file?.id ?? 0, downloadsDir, staged);
    db.prepare(
      "UPDATE releases SET status = 'failed', status_message = 'Could not move files to the library' WHERE release_id = ?",
    ).run(release);

    const result = await retryReleases(db, service, runner, [release]);

    expect(result).toEqual({ redownloading: 1, searching: 0, skipped: [] });
  });

  it("a search error on a release downloaded before is searched again, not retried as a download", async () => {
    const [release = 0] = releaseIdsInOrder(1);
    await searchRelease(release);
    const [candidate] = candidatesOf(release);
    const [file] = candidate?.files ?? [];
    // An earlier download left its file rows behind. The newest search then errored.
    db.prepare(
      "INSERT INTO downloads (release_id, candidate_file_id, state, updated_at) VALUES (?, ?, 'completed', '2026-10-20T00:00:00.000Z')",
    ).run(release, file?.id ?? 0);
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 'errored-search', 'x', 'errored', '2026-10-21T00:00:00.000Z')",
    ).run(release);
    db.prepare("UPDATE releases SET status = 'failed', status_message = 'slskd reported an error for this search' WHERE release_id = ?").run(release);

    const result = await retryReleases(db, service, runner, [release]);

    expect(result).toEqual({ redownloading: 0, searching: 1, skipped: [] });
    await waitForSearch(release);
  });

  it("retry skips a release that is not failed or no good match, and says why", async () => {
    const [release = 0] = releaseIdsInOrder(1);
    db.prepare("UPDATE releases SET status = 'downloaded' WHERE release_id = ?").run(release);

    const result = await retryReleases(db, service, runner, [release, 999999]);

    expect(result).toEqual({
      redownloading: 0,
      searching: 0,
      skipped: [
        { releaseId: release, reason: "status is downloaded" },
        { releaseId: 999999, reason: "not in the collection" },
      ],
    });
  });

  it("answers both bulk routes with 503 when slskd is not configured", async () => {
    const app = buildApp(db, { config, batchRunner: null, downloadService: null, telemetry });
    await app.ready();
    const best = await app.inject({ method: "POST", url: "/api/downloads/best" });
    const retry = await app.inject({ method: "POST", url: "/api/retry", payload: { releaseIds: [1] } });
    expect(best.statusCode).toBe(503);
    expect(retry.statusCode).toBe(503);
    await app.close();
  });

  it("the download best route queues through the same path", async () => {
    const [release = 0] = releaseIdsInOrder(1);
    await searchRelease(release);
    const app = buildApp(db, {
      config,
      batchRunner: runner,
      bulkWorkRunner: bulkWork,
      downloadService: service,
      telemetry,
    });
    await app.ready();

    const response = await app.inject({ method: "POST", url: "/api/downloads/best" });
    expect(response.statusCode).toBe(200);
    expect(response.json().kind).toBe("enqueued");
    await bulkWork.drainForTests();
    expect(releaseStatus(release)).toBe("queued");
    await app.close();
  });

  // The row's own "Take anyway" overrules the floor. A bulk request may not, or the floor would stop guarding anything.
  it("allowBelowFloor sends a below-floor row only when one release asks for it", async () => {
    const [singleRelease = 0, batchReleaseA = 0, batchReleaseB = 0] = releaseIdsInOrder(3);
    await searchRelease(singleRelease);
    await searchRelease(batchReleaseA);
    await searchRelease(batchReleaseB);
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality_floor', 'flac')").run();
    db.prepare("UPDATE candidates SET quality_tier = 'mp3_320'").run();
    const app = buildApp(db, {
      config,
      batchRunner: runner,
      bulkWorkRunner: bulkWork,
      downloadService: service,
      telemetry,
    });
    await app.ready();

    const single = await app.inject({
      method: "POST",
      url: "/api/downloads/best",
      payload: { releaseIds: [singleRelease], allowBelowFloor: true },
    });
    expect(single.json().kind).toBe("enqueued");
    await bulkWork.drainForTests();
    expect(releaseStatus(singleRelease)).toBe("queued");

  // More than one release is a bulk action: the flag is ignored and both stay in the list.
    const batch = await app.inject({
      method: "POST",
      url: "/api/downloads/best",
      payload: { releaseIds: [batchReleaseA, batchReleaseB], allowBelowFloor: true },
    });
    expect(batch.json().kind).toBe("enqueued");
    await bulkWork.drainForTests();
    expect(releaseStatus(batchReleaseA)).toBe("candidates_found");
    await app.close();
  });

  it("work-queue exposes pending bulk release ids", async () => {
    const releaseIds = releaseIdsInOrder(3);
    for (const releaseId of releaseIds) {
      db.prepare("UPDATE releases SET status = 'failed', status_message = 'x' WHERE release_id = ?").run(releaseId);
    }
    const enqueued = bulkWork.enqueueRetry(releaseIds);
    if (enqueued.kind !== "enqueued") throw new Error("expected enqueue");
    const snap = bulkWork.workQueue();
    expect(snap.bulk.pendingByKind.retry).toEqual(releaseIds);
    expect(snap.bulk.pendingByKind.download_best).toEqual([]);
    await bulkWork.halt();
    bulkWork.cancelJob(enqueued.jobId);
  });

  it("cancel clears pending bulk retries", async () => {
    const releaseIds = releaseIdsInOrder(4);
    for (const releaseId of releaseIds) {
      db.prepare("UPDATE releases SET status = 'failed', status_message = 'x' WHERE release_id = ?").run(releaseId);
    }
    const enqueued = bulkWork.enqueueRetry(releaseIds);
    if (enqueued.kind !== "enqueued") throw new Error("expected enqueue");
    await bulkWork.halt();
    const cancelled = bulkWork.cancelJob(enqueued.jobId);
    expect(cancelled.kind).toBe("cancelled");
    if (cancelled.kind === "cancelled") {
      expect(cancelled.jobId).toBe(enqueued.jobId);
      expect(cancelled.pending).toBeGreaterThan(0);
    }
    const pending = (
      db
        .prepare("SELECT COUNT(*) AS n FROM bulk_job_releases WHERE job_id = ? AND state = 'pending'")
        .get(enqueued.jobId) as { n: number }
    ).n;
    expect(pending).toBe(0);
  });
});
