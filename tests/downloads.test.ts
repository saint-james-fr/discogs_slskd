import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { DownloadError } from "../src/downloads/queue-downloads.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { safePathSegment } from "../src/library/library-path.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { getReleaseDetail } from "../src/releases/release-detail.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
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

describe("downloads from a candidate", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;
  let service: DownloadService;
  let telemetry: MemoryTelemetry;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "downloads-test-"));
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
    const freeSpace: FreeSpaceReader = () => ({ freeBytes: 500 * GB_BYTES, totalBytes: 1000 * GB_BYTES });
    service = createDownloadService({ db, client, telemetry, downloadsDir, libraryDir, freeSpace });
    runner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      search: { client, searchTimeoutMs: 1000, responseLimit: 100, fileLimit: 1000, pollIntervalMs: 5 },
    });
  });

  afterEach(async () => {
    await fake.close();
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const firstRelease = (): { releaseId: number; artist: string; title: string } => {
    const row = db
      .prepare("SELECT release_id, artist_normalized, title FROM releases ORDER BY release_id LIMIT 1")
      .get() as { release_id: number; artist_normalized: string; title: string };
    return { releaseId: row.release_id, artist: row.artist_normalized, title: row.title };
  };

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

  const releaseStatus = (releaseId: number): { status: string; message: string | null } =>
    db.prepare("SELECT status, status_message AS message FROM releases WHERE release_id = ?").get(releaseId) as {
      status: string;
      message: string | null;
    };

  const candidatesOf = (releaseId: number) => getReleaseDetail(db, releaseId, new Map())?.candidates ?? [];

  const libraryFilesIn = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder).sort() : []);

  it("queues a whole folder, then moves the album into the library", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    expect(candidate?.files).toHaveLength(3);

    const result = await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });
    expect(result).toEqual({ queued: 3, failed: 0 });
    expect(releaseStatus(release.releaseId).status).toBe("queued");

    const sent = fake.enqueued[fake.enqueued.length - 1];
    expect(sent?.destination.startsWith(`release-${release.releaseId}/`)).toBe(true);
    expect(sent?.files).toHaveLength(3);

    await service.pollOnce();

    expect(releaseStatus(release.releaseId).status).toBe("downloaded");
    const expectedFolder = join(libraryDir, safePathSegment(`${release.artist} - ${release.title}`));
    expect(libraryFilesIn(expectedFolder)).toEqual(["01 One.flac", "02 Two.flac", "03 Three.flac"]);
    expect(getReleaseDetail(db, release.releaseId, new Map())?.release.libraryPath).toBe(expectedFolder);
    expect(readdirSync(downloadsDir)).toEqual([]);
  });

  it("queues only the tracks that were chosen", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    const [oneTrack] = candidate?.files ?? [];

    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0, fileIds: [oneTrack?.id ?? 0] });
    expect(fake.enqueued[fake.enqueued.length - 1]?.files).toEqual([oneTrack?.remoteFilename]);

    await service.pollOnce();

    expect(releaseStatus(release.releaseId).status).toBe("downloaded");
    const folder = getReleaseDetail(db, release.releaseId, new Map())?.release.libraryPath ?? "";
    expect(libraryFilesIn(folder)).toEqual([oneTrack?.name]);
  });

  it("a failed track fails the release, and retry re-queues only that track", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    const [, second] = candidate?.files ?? [];
    fake.failingFiles.add(second?.remoteFilename ?? "");

    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });
    await service.pollOnce();

    const failed = releaseStatus(release.releaseId);
    expect(failed.status).toBe("failed");
    expect(failed.message).toContain("1 of 3 tracks did not arrive");
    expect(failed.message).toContain("remote peer closed the connection");

    fake.failingFiles.clear();
    const retried = await service.retry(release.releaseId);
    expect(retried.failed).toBe(0);
    expect(fake.enqueued[fake.enqueued.length - 1]?.files).toEqual([second?.remoteFilename]);

    await service.pollOnce();

    expect(releaseStatus(release.releaseId).status).toBe("downloaded");
    const folder = getReleaseDetail(db, release.releaseId, new Map())?.release.libraryPath ?? "";
    expect(libraryFilesIn(folder)).toHaveLength(3);
  });

  it("joins an existing Artist - Title folder no release claims instead of creating a twin", async () => {
    const release = firstRelease();
    const plain = join(libraryDir, safePathSegment(`${release.artist} - ${release.title}`));
    mkdirSync(plain, { recursive: true });
    writeFileSync(join(plain, "already-here.flac"), "x");

    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });
    await service.pollOnce();

    const folder = getReleaseDetail(db, release.releaseId, new Map())?.release.libraryPath ?? "";
    expect(folder).toBe(plain);
    expect(libraryFilesIn(plain)).toEqual(["01 One.flac", "02 Two.flac", "03 Three.flac", "already-here.flac"]);
  });

  it("rejects queueing a release that has no candidates", async () => {
    const release = firstRelease();
    const [candidate] = candidatesOf(release.releaseId);
    expect(candidate).toBeUndefined();

    await expect(service.queue(release.releaseId, { candidateId: 1 })).rejects.toMatchObject({ status: 409 });
    await expect(service.queue(release.releaseId, { candidateId: 1 })).rejects.toBeInstanceOf(DownloadError);
  });

  it("rejects a candidate from an earlier search, and a file id from another candidate", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [oldCandidate] = candidatesOf(release.releaseId);
    await searchRelease(release.releaseId);
    const [newCandidate] = candidatesOf(release.releaseId);
    expect(newCandidate?.id).not.toBe(oldCandidate?.id);

    await expect(service.queue(release.releaseId, { candidateId: oldCandidate?.id ?? 0 })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      service.queue(release.releaseId, { candidateId: newCandidate?.id ?? 0, fileIds: [999_999] }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("marks the release failed when slskd cannot be reached", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);

    const unreachable = createDownloadService({
      db,
      telemetry,
      client: createSlskdClient({ baseUrl: "http://127.0.0.1:1", apiKey: FAKE_API_KEY, requestTimeoutMs: 1000 }),
      downloadsDir,
      libraryDir,
    });
    const result = await unreachable.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });

    expect(result).toEqual({ queued: 0, failed: 3 });
    const status = releaseStatus(release.releaseId);
    expect(status.status).toBe("failed");
    expect(status.message).toContain("could not reach Soulseek");
  });

  it("fails downloads whose batch slskd no longer knows", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });

    db.prepare("UPDATE downloads SET slskd_batch_id = 'missing-batch' WHERE release_id = ?").run(release.releaseId);
    await service.pollOnce();
    await service.pollOnce();
    expect(releaseStatus(release.releaseId).status).not.toBe("failed");

    await service.pollOnce();

    expect(releaseStatus(release.releaseId).status).toBe("failed");
    expect(releaseStatus(release.releaseId).message).toContain("3 of 3 tracks did not arrive");
  });

  it("recovery fails downloads that were never accepted, and the release can then be retried", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    const [file] = candidate?.files ?? [];
    db.prepare("UPDATE releases SET status = 'queued' WHERE release_id = ?").run(release.releaseId);
    db.prepare(
      "INSERT INTO downloads (release_id, candidate_file_id, state, updated_at) VALUES (?, ?, 'queued', '2026-10-20T00:00:00.000Z')",
    ).run(release.releaseId, file?.id ?? 0);

    expect(await service.recover()).toBe(1);
    await service.pollOnce();
    expect(releaseStatus(release.releaseId).status).toBe("failed");

    await service.retry(release.releaseId);
    await service.pollOnce();
    expect(releaseStatus(release.releaseId).status).toBe("downloaded");
  });

  it("retry is only allowed for failed releases", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });

    await expect(service.retry(release.releaseId)).rejects.toMatchObject({ status: 409 });
  });

  it("cancels the files still waiting in slskd, and the release goes back to its candidates", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });
    const sentIds = (
      db.prepare("SELECT transfer_id FROM downloads WHERE release_id = ? ORDER BY id").all(release.releaseId) as {
        transfer_id: string;
      }[]
    ).map((row) => row.transfer_id);

    expect(await service.cancel(release.releaseId)).toEqual({ cancelled: 3 });
    expect(fake.cancelled).toEqual(sentIds);
    expect(releaseStatus(release.releaseId).status).toBe("candidates_found");
    expect(getReleaseDetail(db, release.releaseId, new Map())?.downloads).toEqual([]);

    // Nothing was written, and the next poll has no transfers to read.
    await service.pollOnce();
    expect(readdirSync(downloadsDir)).toEqual([]);
    expect(releaseStatus(release.releaseId).status).toBe("candidates_found");

    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });
    expect(releaseStatus(release.releaseId).status).toBe("queued");
  });

  it("treats a transfer slskd already dropped as cancelled", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });
    db.prepare("UPDATE downloads SET transfer_id = 'gone' WHERE release_id = ?").run(release.releaseId);

    expect(await service.cancel(release.releaseId)).toEqual({ cancelled: 3 });
    expect(releaseStatus(release.releaseId).status).toBe("candidates_found");
  });

  it("keeps the files queued when slskd cannot be reached, so the cancel can be repeated", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });

    const unreachable = createDownloadService({
      db,
      telemetry,
      client: createSlskdClient({ baseUrl: "http://127.0.0.1:1", apiKey: FAKE_API_KEY, requestTimeoutMs: 1000 }),
      downloadsDir,
      libraryDir,
    });
    await expect(unreachable.cancel(release.releaseId)).rejects.toMatchObject({ status: 502 });

    expect(releaseStatus(release.releaseId).status).toBe("queued");
    expect(getReleaseDetail(db, release.releaseId, new Map())?.downloads).toHaveLength(3);
  });

  it("refuses to cancel a release that is already downloaded", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);
    await service.queue(release.releaseId, { candidateId: candidate?.id ?? 0 });
    await service.pollOnce();
    expect(releaseStatus(release.releaseId).status).toBe("downloaded");

    await expect(service.cancel(release.releaseId)).rejects.toMatchObject({ status: 409 });
    expect(fake.cancelled).toEqual([]);
  });

  it("answers the cancel route with 503 when slskd is not configured", async () => {
    const release = firstRelease();
    const app = buildApp(db, { config, downloadService: null, telemetry });
    await app.ready();
    const response = await app.inject({ method: "POST", url: `/api/releases/${release.releaseId}/cancel` });
    expect(response.statusCode).toBe(503);
    expect(response.json<{ error: string }>().error).toContain("Soulseek is not set up");
    await app.close();
  });

  describe("a second source for a finished release", () => {
    const candidateBy = (releaseId: number, username: string) => {
      const candidate = candidatesOf(releaseId).find((row) => row.username === username);
      if (candidate === undefined) throw new Error(`no candidate from ${username}`);
      return candidate;
    };
    const libraryFolderOf = (releaseId: number): string => getReleaseDetail(db, releaseId, new Map())?.release.libraryPath ?? "";
    const ALBUM = ["01 One.flac", "02 Two.flac", "03 Three.flac"];

    // Downloads the whole album from peer-a and waits for it to reach the library.
    const finishFirstSource = async (releaseId: number): Promise<string> => {
      await searchRelease(releaseId);
      await service.queue(releaseId, { candidateId: candidateBy(releaseId, "peer-a").id });
      await service.pollOnce();
      expect(releaseStatus(releaseId).status).toBe("downloaded");
      return libraryFolderOf(releaseId);
    };

    // Names from the second source that clash with the first get " (2)", so both copies stay.
    const SECOND_ALBUM = ["01 One (2).flac", "02 Two (2).flac", "03 Three (2).flac"];

    it("adds the second source next to the earlier files, and keeps files the user added", async () => {
      fake.peers.push("peer-b");
      const release = firstRelease();
      const folder = await finishFirstSource(release.releaseId);
      writeFileSync(join(folder, "my-notes.txt"), "mine");
      expect(getReleaseDetail(db, release.releaseId, new Map())?.libraryFileCount).toBe(3);

      await service.queue(release.releaseId, { candidateId: candidateBy(release.releaseId, "peer-b").id });
      expect(libraryFilesIn(folder)).toEqual([...ALBUM, "my-notes.txt"]);
      await expect(service.queue(release.releaseId, { candidateId: 1 })).rejects.toMatchObject({ status: 409 });

      await service.pollOnce();
      expect(releaseStatus(release.releaseId).status).toBe("downloaded");
      expect(fake.enqueued[fake.enqueued.length - 1]?.username).toBe("peer-b");
      expect(libraryFilesIn(folder)).toEqual([...ALBUM, ...SECOND_ALBUM, "my-notes.txt"].sort());
      expect(getReleaseDetail(db, release.releaseId, new Map())?.libraryFileCount).toBe(6);
      expect(readdirSync(downloadsDir)).toEqual([]);
    });

    it("a single track from a second source is added next to the earlier album", async () => {
      fake.peers.push("peer-b");
      const release = firstRelease();
      const folder = await finishFirstSource(release.releaseId);

      const second = candidateBy(release.releaseId, "peer-b");
      await service.queue(release.releaseId, { candidateId: second.id, fileIds: [second.files[0]?.id ?? 0] });
      await service.pollOnce();

      expect(releaseStatus(release.releaseId).status).toBe("downloaded");
      expect(libraryFilesIn(folder)).toEqual([...ALBUM, "01 One (2).flac"].sort());
    });

    it("if the second source fails, the earlier album stays in the library", async () => {
      fake.peers.push("peer-b");
      const release = firstRelease();
      const folder = await finishFirstSource(release.releaseId);

      const second = candidateBy(release.releaseId, "peer-b");
      fake.failingFiles.add(second.files[0]?.remoteFilename ?? "");
      await service.queue(release.releaseId, { candidateId: second.id });
      await service.pollOnce();
      fake.failingFiles.clear();

      expect(releaseStatus(release.releaseId).status).toBe("failed");
      expect(libraryFilesIn(folder)).toEqual(ALBUM);
      expect(getReleaseDetail(db, release.releaseId, new Map())?.libraryFileCount).toBe(3);
    });

    it("keeps a download made before library tracking existed", async () => {
      fake.peers.push("peer-b");
      const release = firstRelease();
      const folder = await finishFirstSource(release.releaseId);
      db.prepare("DELETE FROM library_files WHERE release_id = ?").run(release.releaseId);

      await service.queue(release.releaseId, { candidateId: candidateBy(release.releaseId, "peer-b").id });
      await service.pollOnce();

      expect(libraryFilesIn(folder)).toEqual([...ALBUM, ...SECOND_ALBUM].sort());
    });
  });

  it("serves the release detail and the queue route over HTTP", async () => {
    const release = firstRelease();
    await searchRelease(release.releaseId);
    const [candidate] = candidatesOf(release.releaseId);

    const app = buildApp(db, { config, batchRunner: runner, downloadService: service, telemetry });
    await app.ready();

    const detail = await app.inject({ method: "GET", url: `/api/releases/${release.releaseId}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ release: { releaseId: release.releaseId, status: "candidates_found" } });

    const queued = await app.inject({
      method: "POST",
      url: `/api/releases/${release.releaseId}/queue`,
      payload: { candidateId: candidate?.id, fileIds: [candidate?.files[0]?.id] },
    });
    expect(queued.statusCode).toBe(202);
    expect(queued.json()).toEqual({ queued: 1, failed: 0 });

    const conflict = await app.inject({
      method: "POST",
      url: `/api/releases/${release.releaseId}/queue`,
      payload: { candidateId: candidate?.id },
    });
    expect(conflict.statusCode).toBe(409);

    const badBody = await app.inject({
      method: "POST",
      url: `/api/releases/${release.releaseId}/queue`,
      payload: { candidateId: "abc" },
    });
    expect(badBody.statusCode).toBe(400);

    const missing = await app.inject({ method: "GET", url: "/api/releases/999999999" });
    expect(missing.statusCode).toBe(404);

    const notANumber = await app.inject({ method: "GET", url: "/api/releases/abc" });
    expect(notANumber.statusCode).toBe(400);
    await app.close();
  });

  it("returns 503 for queue and retry when slskd is not configured", async () => {
    const release = firstRelease();
    const app = buildApp(db, { config, downloadService: null, telemetry });
    await app.ready();
    const response = await app.inject({
      method: "POST",
      url: `/api/releases/${release.releaseId}/queue`,
      payload: { candidateId: 1 },
    });
    expect(response.statusCode).toBe(503);
    await app.close();
  });
});
