import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { createDownloadService, type DownloadService } from "../src/downloads/download-service.ts";
import type { TransferTimeouts } from "../src/downloads/transfer-progress.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { createSlskdClient, SlskdError, type SlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryClock, type MemoryClock } from "./helpers/memory-clock.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Row = {
  id: number;
  state: string;
  hedge_of: number | null;
  peer: string;
  transfer_id: string | null;
  file: string;
};

describe("hedging a slow queued file", () => {
  let tmp: string;
  let downloadsDir: string;
  let incompleteDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;
  let clock: MemoryClock;
  let telemetry: MemoryTelemetry;
  let client: SlskdClient;
  // What peer-b shares for the search text. A test changes it to make peer-b lack the track.
  let peerBFiles: (searchText: string) => ReturnType<typeof albumFor>;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "hedge-test-"));
    downloadsDir = join(tmp, "downloads");
    incompleteDir = join(tmp, "incomplete");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir);
    // The library folder is created on the first album, but the guard lists it: it has to exist on disk.
    mkdirSync(libraryDir, { recursive: true });
    mkdirSync(incompleteDir, { recursive: true });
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
    client = createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 });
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

  // A service with hedging timed for a test: a queued file is hedged once it has waited hedgeAfterMs.
  const serviceWith = (
    options: { hedgeAfterMs?: number; timeouts?: TransferTimeouts; client?: SlskdClient } = {},
  ): DownloadService =>
    createDownloadService({
      db,
      client: options.client ?? client,
      telemetry,
      downloadsDir,
      incompleteDir,
      libraryDir,
      clock,
      hedgeAfterMs: options.hedgeAfterMs ?? 5,
      timeouts: options.timeouts ?? { stallAfterMs: 60_000, queueWaitLimitMs: 60_000 },
    });

  const enableHedging = (): void => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('hedge_enabled', '1')").run();
  };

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

  const isChosen = (candidateId: number): number =>
    (db.prepare("SELECT is_chosen FROM candidates WHERE id = ?").get(candidateId) as { is_chosen: number }).is_chosen;

  const rowsOf = (releaseId: number): Row[] =>
    db
      .prepare(
        `SELECT d.id, d.state, d.hedge_of, c.peer_username AS peer, d.transfer_id, cf.remote_filename AS file
         FROM downloads d
         JOIN candidate_files cf ON cf.id = d.candidate_file_id
         JOIN candidates c ON c.id = cf.candidate_id
         WHERE d.release_id = ? ORDER BY d.id`,
      )
      .all(releaseId) as Row[];

  const primaryOf = (releaseId: number): Row => rowsOf(releaseId).find((row) => row.hedge_of === null) as Row;
  const hedgeOf = (releaseId: number): Row => rowsOf(releaseId).find((row) => row.hedge_of !== null) as Row;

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

  // peer-a holds the track in the queue, so it never starts unless a test lets it.
  const queueHeldPrimary = async (service: DownloadService, releaseId: number): Promise<void> => {
    const peerA = candidateIdOf(releaseId, "peer-a");
    fake.holdPeers.set("peer-a", "queued");
    await service.queue(releaseId, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });
  };

  it("sends a slow queued file to a second source, and cancels the primary once the second copy is complete", async () => {
    enableHedging();
    const release = firstRelease();
    await searchRelease(release);
    const service = serviceWith();
    await queueHeldPrimary(service, release);

    await service.pollOnce();
    await sleep(10);
    await service.pollOnce();
    expect(sentTo()).toEqual(["peer-a", "peer-b"]);

    await service.pollOnce();

    const primary = primaryOf(release);
    expect(primary).toMatchObject({ state: "superseded", peer: "peer-a" });
    expect(hedgeOf(release)).toMatchObject({ state: "completed", peer: "peer-b", hedge_of: primary.id });
    expect(fake.cancelled).toContain(primary.transfer_id);
    expect(releaseStatus(release)).toBe("downloaded");
    // The hedge never changes which candidate is chosen (R10).
    expect(isChosen(candidateIdOf(release, "peer-a"))).toBe(1);
    expect(isChosen(candidateIdOf(release, "peer-b"))).toBe(0);
  });

  it("cancels the hedge when the primary starts first, and sends the file to one extra source only", async () => {
    enableHedging();
    const release = firstRelease();
    await searchRelease(release);
    const service = serviceWith({ hedgeAfterMs: 5 });
    const peerA = candidateIdOf(release, "peer-a");
    fake.delayedStarts.set("peer-a", { startAfterMs: 60, inProgressMs: 10_000 });
    fake.holdPeers.set("peer-b", "queued");
    await service.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

    await service.pollOnce();
    await sleep(10);
    await service.pollOnce();
    await sleep(80);
    await service.pollOnce();
    await service.pollOnce();

    expect(primaryOf(release)).toMatchObject({ state: "downloading", peer: "peer-a" });
    expect(hedgeOf(release)).toMatchObject({ state: "superseded", peer: "peer-b" });
    expect(fake.cancelled).toContain(hedgeOf(release).transfer_id);
    expect(sentTo()).toEqual(["peer-a", "peer-b"]);
  });

  it("does not hedge when hedging is off", async () => {
    const release = firstRelease();
    await searchRelease(release);
    const service = serviceWith();
    await queueHeldPrimary(service, release);

    await service.pollOnce();
    await sleep(10);
    await service.pollOnce();

    expect(sentTo()).toEqual(["peer-a"]);
    expect(rowsOf(release)).toHaveLength(1);
  });

  it("does not hedge when the second source has no free upload slot", async () => {
    enableHedging();
    const release = firstRelease();
    await searchRelease(release);
    db.prepare("UPDATE candidates SET free_upload_slots = 0 WHERE peer_username = 'peer-b'").run();
    const service = serviceWith();
    await queueHeldPrimary(service, release);

    await service.pollOnce();
    await sleep(10);
    await service.pollOnce();

    expect(sentTo()).toEqual(["peer-a"]);
  });

  it("does not hedge when no other source has the track, and the queue limit still fails the file", async () => {
    enableHedging();
    peerBFiles = () => [];
    const release = firstRelease();
    await searchRelease(release);
    const service = serviceWith({ timeouts: { stallAfterMs: 60_000, queueWaitLimitMs: 20 } });
    await queueHeldPrimary(service, release);

    await service.pollOnce();
    await sleep(40);
    await service.pollOnce();

    expect(sentTo()).toEqual(["peer-a"]);
    expect(rowsOf(release).some((row) => row.hedge_of !== null)).toBe(false);
    expect(releaseStatus(release)).toBe("failed");
  });

  it("supersedes a queued file that times out while its hedge completes, instead of failing it over", async () => {
    enableHedging();
    const release = firstRelease();
    await searchRelease(release);
    const service = serviceWith({ timeouts: { stallAfterMs: 60_000, queueWaitLimitMs: 30 } });
    await queueHeldPrimary(service, release);

    await service.pollOnce();
    await sleep(10);
    await service.pollOnce();
    await sleep(40);
    await service.pollOnce();

    expect(primaryOf(release)).toMatchObject({ state: "superseded", peer: "peer-a" });
    expect(hedgeOf(release)).toMatchObject({ state: "completed", peer: "peer-b" });
    expect(sentTo()).toEqual(["peer-a", "peer-b"]);
    expect(releaseStatus(release)).toBe("downloaded");
  });

  it("keeps the primary queued when its hedge fails, and does not fail the file over", async () => {
    enableHedging();
    fake.bannedPeers.add("peer-b");
    const release = firstRelease();
    await searchRelease(release);
    const service = serviceWith();
    await queueHeldPrimary(service, release);

    await service.pollOnce();
    await sleep(10);
    await service.pollOnce();
    await service.pollOnce();

    expect(hedgeOf(release)).toMatchObject({ state: "superseded", peer: "peer-b" });
    expect(primaryOf(release)).toMatchObject({ state: "queued", peer: "peer-a" });
    expect(sentTo()).toEqual(["peer-a", "peer-b"]);
    expect(releaseStatus(release)).toBe("queued");
  });

  it("retries the cancel of a losing primary on the next poll when the cancel fails", async () => {
    enableHedging();
    const release = firstRelease();
    await searchRelease(release);
    let cancelFails = true;
    const flakyClient: SlskdClient = {
      ...client,
      cancelTransfer: async (username, transferId) => {
        if (cancelFails) throw new SlskdError("cancel refused", 500);
        return client.cancelTransfer(username, transferId);
      },
    };
    const service = serviceWith({ client: flakyClient });
    await queueHeldPrimary(service, release);

    await service.pollOnce();
    await sleep(10);
    await service.pollOnce();
    await service.pollOnce();

    expect(primaryOf(release)).toMatchObject({ state: "queued" });
    expect(hedgeOf(release)).toMatchObject({ state: "completed" });

    cancelFails = false;
    await service.pollOnce();

    expect(primaryOf(release)).toMatchObject({ state: "superseded" });
    expect(releaseStatus(release)).toBe("downloaded");
  });

  it("removes the partial file of a cancelled hedge from incomplete/<user>/", async () => {
    enableHedging();
    const release = firstRelease();
    await searchRelease(release);
    const service = serviceWith({ hedgeAfterMs: 5 });
    const peerA = candidateIdOf(release, "peer-a");
    // The primary starts in the same poll as the hedge: the primary wins and the hedge is cancelled.
    fake.delayedStarts.set("peer-a", { startAfterMs: 60, inProgressMs: 10_000 });
    fake.delayedStarts.set("peer-b", { startAfterMs: 0, inProgressMs: 10_000 });
    await service.queue(release, { candidateId: peerA, fileIds: [fileIdOf(peerA, "01 One")] });

    await service.pollOnce();
    await sleep(10);
    await service.pollOnce();
    // slskd keeps a cancelled transfer's partial under its incomplete folder, one folder per user.
    const partialDir = join(incompleteDir, "peer-b", "Music", "Peer B");
    mkdirSync(partialDir, { recursive: true });
    writeFileSync(join(partialDir, "01 One.flac"), "partial");
    await sleep(80);
    await service.pollOnce();

    expect(primaryOf(release)).toMatchObject({ state: "downloading" });
    expect(hedgeOf(release)).toMatchObject({ state: "superseded" });
    expect(fake.cancelled).toContain(hedgeOf(release).transfer_id);
    expect(existsSync(join(partialDir, "01 One.flac"))).toBe(false);
  });

  it("when both copies finish in the same poll, keeps the primary's copy and removes the hedge's", async () => {
    enableHedging();
    const release = firstRelease();
    await searchRelease(release);
    const service = serviceWith();
    await queueHeldPrimary(service, release);

    await service.pollOnce();
    await sleep(10);
    await service.pollOnce();
    // The primary now finishes, in the same poll that the hedge completes.
    fake.holdPeers.delete("peer-a");
    await service.pollOnce();

    expect(primaryOf(release)).toMatchObject({ state: "completed" });
    expect(hedgeOf(release)).toMatchObject({ state: "superseded" });
    const hedgeStaging = db
      .prepare("SELECT staging_dir FROM downloads WHERE id = ?")
      .get(hedgeOf(release).id) as { staging_dir: string };
    expect(existsSync(join(downloadsDir, hedgeStaging.staging_dir))).toBe(false);
    expect(releaseStatus(release)).toBe("downloaded");
    const libraryFiles = existsSync(libraryDir) ? readdirSync(libraryDir, { recursive: true, encoding: "utf8" }) : [];
    expect(libraryFiles.filter((name) => name.endsWith("01 One.flac"))).toHaveLength(1);
  });
});
