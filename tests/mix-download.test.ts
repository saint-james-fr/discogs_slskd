import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { getReleaseDetail } from "../src/releases/release-detail.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Peer A has the album in FLAC, peer B in MP3 320. The mix takes whichever format is better per track.
const filesFor = (searchText: string, peer: string) =>
  ["01 One", "02 Two", "03 Three"].map((track) => ({
    filename: `Music\\${searchText}\\${track}.${peer === "peer-a" ? "flac" : "mp3"}`,
    size: peer === "peer-a" ? 20_000_000 : 9_000_000,
    extension: peer === "peer-a" ? "flac" : "mp3",
    bitRate: peer === "peer-a" ? null : 320,
    bitDepth: peer === "peer-a" ? 16 : null,
    sampleRate: peer === "peer-a" ? 44_100 : null,
    length: 240,
    isLocked: false,
  }));

describe("a mix of several candidates", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;
  let service: DownloadService;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "mix-test-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir);
    // The library folder is created on the first album, but the guard lists it: it has to exist on disk.
    mkdirSync(libraryDir, { recursive: true });

    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });

    fake = await startFakeSlskd({ respond: filesFor, downloadsDir });
    fake.peers.push("peer-a", "peer-b");
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    const telemetry = createMemoryTelemetry();
    service = createDownloadService({ db, client, telemetry, downloadsDir, libraryDir });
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

  const firstReleaseId = (): number =>
    (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number }).release_id;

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

  it("sends each track to the peer holding it, as one batch per peer", async () => {
    const releaseId = firstReleaseId();
    await searchRelease(releaseId);
    const candidates = getReleaseDetail(db, releaseId, new Map())?.candidates ?? [];
    expect(candidates.length).toBeGreaterThanOrEqual(2);

    // The FLAC folder is rank 1; take its first track and the MP3 folder's other two.
    const flac = candidates.find((candidate) => candidate.tier === "flac");
    const mp3 = candidates.find((candidate) => candidate.tier === "mp3_320");
    if (flac === undefined || mp3 === undefined) throw new Error("both peers should answer");
    const picks = [
      { candidateId: flac.id, fileId: flac.files[0]?.id ?? 0 },
      ...mp3.files.slice(1).map((file) => ({ candidateId: mp3.id, fileId: file.id })),
    ];

    const result = await service.mix(releaseId, picks);
    expect(result).toEqual({ queued: 3, failed: 0 });
    expect(fake.enqueued).toHaveLength(2);
    expect(fake.enqueued[0]?.username).toBe("peer-a");
    expect(fake.enqueued[0]?.files).toEqual([flac.files[0]?.remoteFilename]);
    expect(fake.enqueued[1]?.files).toHaveLength(2);

    await service.pollOnce();
    const folder = getReleaseDetail(db, releaseId, new Map())?.release.libraryPath ?? "";
    expect(readdirSync(folder).sort()).toEqual(["01 One.flac", "02 Two.mp3", "03 Three.mp3"]);
    expect(readdirSync(downloadsDir)).toEqual([]);
  });

  it("sends nothing when one peer's batch repeats a file", async () => {
    const releaseId = firstReleaseId();
    await searchRelease(releaseId);
    const candidates = getReleaseDetail(db, releaseId, new Map())?.candidates ?? [];
    const flac = candidates.find((candidate) => candidate.tier === "flac");
    const mp3 = candidates.find((candidate) => candidate.tier === "mp3_320");
    if (flac === undefined || mp3 === undefined) throw new Error("both peers should answer");
    const repeated = flac.files[0];
    const other = mp3.files[0];
    if (repeated === undefined || other === undefined) throw new Error("both peers should have a file");

    await expect(
      service.mix(releaseId, [
        { candidateId: flac.id, fileId: repeated.id },
        { candidateId: flac.id, fileId: repeated.id },
        { candidateId: mp3.id, fileId: other.id },
      ]),
    ).rejects.toThrow(/listed twice/);

    expect(fake.enqueued).toEqual([]);
    const rows = db.prepare("SELECT COUNT(*) AS n FROM downloads WHERE release_id = ?").get(releaseId) as { n: number };
    expect(rows.n).toBe(0);
  });

  it("rejects a pick that names a file of another candidate", async () => {
    const releaseId = firstReleaseId();
    await searchRelease(releaseId);
    const [first, second] = getReleaseDetail(db, releaseId, new Map())?.candidates ?? [];
    if (first === undefined || second === undefined) throw new Error("two candidates expected");

    await expect(
      service.mix(releaseId, [{ candidateId: first.id, fileId: second.files[0]?.id ?? 0 }]),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("after a mix fails, another source can replace it", async () => {
    const releaseId = firstReleaseId();
    await searchRelease(releaseId);
    const candidates = getReleaseDetail(db, releaseId, new Map())?.candidates ?? [];
    const flac = candidates.find((candidate) => candidate.tier === "flac");
    const mp3 = candidates.find((candidate) => candidate.tier === "mp3_320");
    if (flac === undefined || mp3 === undefined) throw new Error("both peers should answer");

    const mixPicks = [
      { candidateId: flac.id, fileId: flac.files[0]?.id ?? 0 },
      ...mp3.files.slice(1).map((file) => ({ candidateId: mp3.id, fileId: file.id })),
    ];
    for (const file of [...flac.files, ...mp3.files]) {
      fake.failingFiles.add(file.remoteFilename);
    }

    await service.mix(releaseId, mixPicks);
    for (let attempt = 0; attempt < 50; attempt += 1) {
      await service.pollOnce();
      const status = (db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string })
        .status;
      if (status === "failed") break;
      await sleep(10);
    }

    expect((db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string }).status).toBe(
      "failed",
    );
    fake.failingFiles.clear();

    await expect(service.queue(releaseId, { candidateId: mp3.id })).resolves.toMatchObject({ queued: 3, failed: 0 });
  });
});
