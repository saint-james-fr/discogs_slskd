import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import type { TransferTimeouts } from "../src/downloads/transfer-progress.ts";
import { trackKeyOf } from "../src/downloads/switch-candidate.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";

const FIXTURE_PATH = new URL("../parisgoodrecords-collection-20261020-2011.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("trackKeyOf", () => {
  it("matches the same track across folders, ignoring track number, folder and extension", () => {
    expect(trackKeyOf("Music\\Peer A\\01. Welcome To My Love.flac")).toBe(trackKeyOf("Other/1 - welcome to my love.mp3"));
    expect(trackKeyOf("Music\\x\\02 Star Child.flac")).not.toBe(trackKeyOf("Music\\x\\01 Welcome To My Love.flac"));
  });

  it("matches a file named 'Artist - Title' with one named 'Title' when the release artist is given", () => {
    expect(trackKeyOf("@@x\\Pete Escovedo - The Island\\01 Pete Escovedo - Having A Good Time.mp3", "Pete Escovedo")).toBe(
      trackKeyOf("@@y\\The Island\\01 Having a good time.mp3"),
    );
    expect(trackKeyOf("DJ Rasoul - The Midnight Funk.flac", "DJ Rasoul")).toBe(trackKeyOf("01 the midnight funk.flac"));
  });
});

describe("moving failed downloads to another source", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;
  let downloads: DownloadService;
  // What peer-b shares for the search text. Tests change it to make peer-b lack the track.
  let peerBFiles: (searchText: string) => ReturnType<typeof albumFor>;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "switch-test-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir);
    peerBFiles = albumFor;

    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });

    fake = await startFakeSlskd({
      respond: (searchText, username) => (username === "peer-b" ? peerBFiles(searchText) : albumFor(searchText)),
      downloadsDir,
    });
    fake.peers.push("peer-b");
    const client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
    runner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      search: { client, searchTimeoutMs: 1000, responseLimit: 100, fileLimit: 1000, pollIntervalMs: 5 },
    });
    downloads = createDownloadService({ db, client, downloadsDir, libraryDir });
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

  const candidateIdOf = (releaseId: number, username: string): number =>
    (
      db
        .prepare("SELECT id FROM candidates WHERE release_id = ? AND peer_username = ? ORDER BY id LIMIT 1")
        .get(releaseId, username) as { id: number }
    ).id;

  const fileIdOf = (candidateId: number, nameFragment: string): number =>
    (
      db
        .prepare("SELECT id FROM candidate_files WHERE candidate_id = ? AND remote_filename LIKE ?")
        .get(candidateId, `%${nameFragment}%`) as { id: number }
    ).id;

  const fileNameOf = (fileId: number): string =>
    (db.prepare("SELECT remote_filename FROM candidate_files WHERE id = ?").get(fileId) as { remote_filename: string })
      .remote_filename;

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

  const sentTo = (): string[] => fake.enqueued.map((batch) => batch.username);

  it("a single track refused by the peer moves to the same track of the next candidate, and is marked refused", async () => {
    const release = firstRelease();
    fake.bannedPeers.add("peer-a");
    await searchRelease(release);
    const peerA = candidateIdOf(release, "peer-a");
    await downloads.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

    await downloads.pollOnce();

    expect(sentTo()).toEqual(["peer-a", "peer-b"]);
    expect(fake.enqueued[1]?.files).toEqual([expect.stringMatching(/01 One\.flac$/)]);
    const refused = db.prepare("SELECT rejected_at FROM candidates WHERE id = ?").get(peerA) as { rejected_at: string | null };
    expect(refused.rejected_at).not.toBeNull();
    await downloads.pollOnce();
    await downloads.pollOnce();
    expect(releaseStatus(release)).toBe("downloaded");
  });

  it("a whole folder refused by the peer moves to the whole folder of the next candidate", async () => {
    const release = firstRelease();
    fake.bannedPeers.add("peer-a");
    await searchRelease(release);
    const peerA = candidateIdOf(release, "peer-a");
    await downloads.queue(release, { candidateId: peerA });

    await downloads.pollOnce();

    expect(sentTo()).toEqual(["peer-a", "peer-b"]);
    expect(fake.enqueued[1]?.files).toHaveLength(3);
  });

  it("when no other candidate has the track, the release stays failed and nothing is sent again", async () => {
    const release = firstRelease();
    peerBFiles = (searchText) => albumFor(searchText).slice(1);
    fake.bannedPeers.add("peer-a");
    await searchRelease(release);
    const peerA = candidateIdOf(release, "peer-a");
    await downloads.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

    await downloads.pollOnce();
    await downloads.pollOnce();

    expect(sentTo()).toEqual(["peer-a"]);
    expect(releaseStatus(release)).toBe("failed");
  });

  it("a file that errors moves to another source, and finishes the release there", async () => {
    const release = firstRelease();
    await searchRelease(release);
    const peerA = candidateIdOf(release, "peer-a");
    fake.failingFiles.add(fileNameOf(fileIdOf(peerA, "02 Two")));
    await downloads.queue(release, { candidateId: peerA });

    await downloads.pollOnce();

    expect(sentTo()).toEqual(["peer-a", "peer-b"]);
    expect(fake.enqueued[1]?.files).toEqual([expect.stringMatching(/02 Two\.flac$/)]);
    fake.failingFiles.clear();
    await downloads.pollOnce();
    await downloads.pollOnce();
    expect(releaseStatus(release)).toBe("downloaded");
  });

  it("when every other source fails the same file too, no source is used twice, and retry tries the last one again", async () => {
    const release = firstRelease();
    await searchRelease(release);
    const peerA = candidateIdOf(release, "peer-a");
    fake.failingFiles.add(fileNameOf(fileIdOf(peerA, "02 Two")));
    await downloads.queue(release, { candidateId: peerA });

    await downloads.pollOnce();
    await downloads.pollOnce();
    await downloads.pollOnce();
    expect(sentTo()).toEqual(["peer-a", "peer-b"]);
    expect(releaseStatus(release)).toBe("failed");

    await downloads.retry(release);
    expect(sentTo()).toEqual(["peer-a", "peer-b", "peer-b"]);
  });

  describe("stale transfers", () => {
    // A service that gives up on a stalled or queued file after the given limits, instead of the two-minute defaults.
    const serviceWith = (timeouts: TransferTimeouts): DownloadService =>
      createDownloadService({
        db,
        client: createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 }),
        downloadsDir,
        libraryDir,
        timeouts,
      });

    it("a file still queued at its peer after the limit is cancelled in slskd and moves to another source", async () => {
      const release = firstRelease();
      fake.holdPeers.set("peer-a", "queued");
      await searchRelease(release);
      const peerA = candidateIdOf(release, "peer-a");
      downloads = serviceWith({ stallAfterMs: 60_000, queueWaitLimitMs: 1 });
      await downloads.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

      await downloads.pollOnce();
      await sleep(5);
      await downloads.pollOnce();

      expect(fake.cancelled).toHaveLength(1);
      expect(sentTo()).toEqual(["peer-a", "peer-b"]);
      fake.holdPeers.clear();
      await downloads.pollOnce();
      expect(releaseStatus(release)).toBe("downloaded");
    });

    it("a file that moves no bytes for the limit is cancelled in slskd and moves to another source", async () => {
      const release = firstRelease();
      fake.holdPeers.set("peer-a", "stalled");
      await searchRelease(release);
      const peerA = candidateIdOf(release, "peer-a");
      downloads = serviceWith({ stallAfterMs: 1, queueWaitLimitMs: 60_000 });
      await downloads.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

      await downloads.pollOnce();
      await sleep(5);
      await downloads.pollOnce();

      expect(fake.cancelled).toHaveLength(1);
      expect(sentTo()).toEqual(["peer-a", "peer-b"]);
      fake.holdPeers.clear();
      await downloads.pollOnce();
      expect(releaseStatus(release)).toBe("downloaded");
    });
  });
});
