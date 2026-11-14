import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import type { TransferTimeouts } from "../src/downloads/transfer-progress.ts";
import { recordQueueExpiry } from "../src/downloads/peer-memory.ts";
import { trackKeyOf } from "../src/search/track-key.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { rankedCandidateRows } from "../src/search/ranked-candidates.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryClock, type MemoryClock } from "./helpers/memory-clock.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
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
  let clock: MemoryClock;
  let telemetry: MemoryTelemetry;
  // What peer-b shares for the search text. Tests change it to make peer-b lack the track.
  let peerBFiles: (searchText: string) => ReturnType<typeof albumFor>;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "switch-test-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir);
    // The library folder is created on the first album, but the guard lists it: it has to exist on disk.
    mkdirSync(libraryDir, { recursive: true });
    peerBFiles = albumFor;
    clock = createMemoryClock();
    telemetry = createMemoryTelemetry();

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
      search: { client, searchTimeoutMs: 1000, responseLimit: 100, fileLimit: 1000, pollIntervalMs: 5, clock },
    });
    downloads = createDownloadService({ db, client, telemetry, downloadsDir, libraryDir, clock });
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

  describe("offline peers", () => {
    const secondRelease = (): number =>
      (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1 OFFSET 1").get() as { release_id: number })
        .release_id;

    const activityMessages = (): string[] =>
      (db.prepare("SELECT message FROM activity_log ORDER BY id").all() as { message: string }[]).map((row) => row.message);

    const HOUR_MS = 60 * 60_000;

    // peer-a answers offline for the first release, so its files move to peer-b.
    const moveFirstReleaseOffPeerA = async (): Promise<number> => {
      const release = firstRelease();
      await searchRelease(release);
      fake.offlinePeers.add("peer-a");
      await downloads.queue(release, { candidateId: candidateIdOf(release, "peer-a") });
      return release;
    };

    it("an offline peer's files move to the next source at once, and the peer is skipped rather than refused", async () => {
      const release = firstRelease();
      await searchRelease(release);
      fake.offlinePeers.add("peer-a");
      const peerA = candidateIdOf(release, "peer-a");
      await downloads.queue(release, { candidateId: peerA });

      expect(fake.offlineAttempts).toEqual(["peer-a"]);
      expect(sentTo()).toEqual(["peer-b"]);
      const refused = db.prepare("SELECT rejected_at FROM candidates WHERE id = ?").get(peerA) as {
        rejected_at: string | null;
      };
      expect(refused.rejected_at).toBeNull();
      expect(await clock.isSkipped("peer-a")).toBe(true);
      const messages = activityMessages();
      expect(messages.some((message) => message.includes("peer-a appears to be offline"))).toBe(true);
      expect(messages.some((message) => message.includes("slskd unreachable"))).toBe(false);

      await downloads.pollOnce();
      await downloads.pollOnce();
      expect(releaseStatus(release)).toBe("downloaded");
    });

    it("a peer skipped for one release is not asked for another while the window lasts", async () => {
      await moveFirstReleaseOffPeerA();
      // peer-b now refuses, so the second release has no source left except peer-a, which is skipped.
      fake.bannedPeers.add("peer-b");
      const second = secondRelease();
      await searchRelease(second);
      await downloads.queue(second, { candidateId: candidateIdOf(second, "peer-b") });
      await downloads.pollOnce();
      await downloads.pollOnce();

      expect(fake.offlineAttempts).toEqual(["peer-a"]);
      expect(releaseStatus(second)).toBe("failed");
      expect(
        activityMessages().some((message) => message.includes("1 peer is skipped as offline") && message.includes("min")),
      ).toBe(true);
    });

    it("once the window has passed, the peer is asked again", async () => {
      await moveFirstReleaseOffPeerA();
      clock.advance(HOUR_MS);
      fake.bannedPeers.add("peer-b");
      const second = secondRelease();
      await searchRelease(second);
      await downloads.queue(second, { candidateId: candidateIdOf(second, "peer-b") });
      await downloads.pollOnce();
      await downloads.pollOnce();

      expect(fake.offlineAttempts).toEqual(["peer-a", "peer-a"]);
    });

    it("a search response from the peer ends its skip", async () => {
      await moveFirstReleaseOffPeerA();
      expect(await clock.isSkipped("peer-a")).toBe(true);

      fake.offlinePeers.delete("peer-a");
      await searchRelease(secondRelease());

      expect(await clock.isSkipped("peer-a")).toBe(false);
    });

    it("with no other source, the release names the skipped peers and when they return, and retry leaves them out", async () => {
      peerBFiles = (searchText) => albumFor(searchText).slice(1);
      const release = firstRelease();
      await searchRelease(release);
      fake.offlinePeers.add("peer-a");
      const peerA = candidateIdOf(release, "peer-a");
      await downloads.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

      expect(releaseStatus(release)).toBe("failed");
      expect(
        activityMessages().some(
          (message) => message.includes("1 peer is skipped as offline") && message.includes("returns in 60 min"),
        ),
      ).toBe(true);

      const outcome = await downloads.retry(release);
      expect(outcome.heldForSkippedPeers).toBe(1);
      expect(fake.offlineAttempts).toEqual(["peer-a"]);
      expect(sentTo()).toEqual([]);
    });

    it("with Redis down, an offline peer is not asked again within the same failover", async () => {
      peerBFiles = (searchText) => albumFor(searchText).slice(1);
      const release = firstRelease();
      await searchRelease(release);
      clock.down = true;
      fake.offlinePeers.add("peer-a");
      const peerA = candidateIdOf(release, "peer-a");
      await downloads.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

      expect(fake.offlineAttempts).toEqual(["peer-a"]);
      expect(releaseStatus(release)).toBe("failed");
    });
  });

  describe("stale transfers", () => {
    // A service that gives up on a stalled or queued file after the given limits, instead of the two-minute defaults.
    const serviceWith = (timeouts: TransferTimeouts): DownloadService =>
      createDownloadService({
        db,
        client: createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 }),
        telemetry,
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

  describe("peer memory for queue expiries", () => {
    const limitedService = (timeouts: TransferTimeouts): DownloadService =>
      createDownloadService({
        db,
        client: createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 }),
        telemetry,
        downloadsDir,
        libraryDir,
        clock,
        timeouts,
      });

    const expiriesOf = (): { username: string }[] =>
      db.prepare("SELECT username FROM peer_queue_expiries ORDER BY id").all() as { username: string }[];

    const peersInRankOrder = (releaseId: number): string[] => {
      const searchId = (
        db.prepare("SELECT search_id FROM candidates WHERE release_id = ? LIMIT 1").get(releaseId) as {
          search_id: number;
        }
      ).search_id;
      return rankedCandidateRows(db, releaseId, searchId).map((row) => row.peer_username);
    };

    const expire = (username: string, releaseId: number, when: Date, downloadId: number): void =>
      recordQueueExpiry(db, { username, releaseId, downloadId, now: when });

    it("records at most one expiry row per download", () => {
      const release = firstRelease();
      const when = new Date();
      expire("peer-a", release, when, 99);
      expire("peer-a", release, when, 99);
      const row = db.prepare("SELECT COUNT(*) AS n FROM peer_queue_expiries WHERE download_id = 99").get() as {
        n: number;
      };
      expect(row.n).toBe(1);
    });

    it("a file given up for its queue wait is recorded against its peer", async () => {
      const release = firstRelease();
      fake.holdPeers.set("peer-a", "queued");
      await searchRelease(release);
      const peerA = candidateIdOf(release, "peer-a");
      downloads = limitedService({ stallAfterMs: 60_000, queueWaitLimitMs: 1 });
      await downloads.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

      await downloads.pollOnce();
      await sleep(5);
      await downloads.pollOnce();

      expect(expiriesOf()).toEqual([{ username: "peer-a" }]);
    });

    it("a stall is not recorded against its peer", async () => {
      const release = firstRelease();
      fake.holdPeers.set("peer-a", "stalled");
      await searchRelease(release);
      const peerA = candidateIdOf(release, "peer-a");
      downloads = limitedService({ stallAfterMs: 1, queueWaitLimitMs: 60_000 });
      await downloads.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

      await downloads.pollOnce();
      await sleep(5);
      await downloads.pollOnce();

      expect(sentTo()).toEqual(["peer-a", "peer-b"]);
      expect(expiriesOf()).toEqual([]);
    });

    it("two queue expiries in the last seven days rank that peer after the other peers", async () => {
      const release = firstRelease();
      await searchRelease(release);
      const before = peersInRankOrder(release);
      const demoted = before[0] as string;
      expire(demoted, release, new Date(), 1);
      expire(demoted, release, new Date(), 2);

      expect(peersInRankOrder(release)).toEqual([
        ...before.filter((peer) => peer !== demoted),
        ...before.filter((peer) => peer === demoted),
      ]);
    });

    it("one queue expiry does not change the ranking", async () => {
      const release = firstRelease();
      await searchRelease(release);
      const before = peersInRankOrder(release);
      expire(before[0] as string, release, new Date(), 1);

      expect(peersInRankOrder(release)).toEqual(before);
    });

    it("queue expiries older than seven days are ignored", async () => {
      const release = firstRelease();
      await searchRelease(release);
      const before = peersInRankOrder(release);
      const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
      expire(before[0] as string, release, eightDaysAgo, 1);
      expire(before[0] as string, release, eightDaysAgo, 2);

      expect(peersInRankOrder(release)).toEqual(before);
    });
  });
});
