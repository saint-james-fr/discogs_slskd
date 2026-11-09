import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { pollDownloads } from "../src/downloads/poll-downloads.ts";
import { readPendingTelemetry, telemetryFor } from "../src/downloads/telemetry-store.ts";
import {
  etaSecondsOf,
  isStalled,
  nextProgressChangedAt,
  nextSpeedBps,
  STALL_AFTER_MS,
} from "../src/downloads/transfer-progress.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import type { SlskdClient } from "../src/slskd/client.ts";
import type { SlskdBatch, SlskdTransfer } from "../src/slskd/types.ts";
import { listReleases } from "../src/releases/list-releases.ts";
import { getReleaseDetail } from "../src/releases/release-detail.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);

const at = (iso: string): Date => new Date(iso);

describe("nextSpeedBps", () => {
  it("is unknown until a previous sample exists", () => {
    expect(nextSpeedBps({ bytesTransferred: null, sampledAt: null, speedBps: null }, 500, at("2026-10-20T10:00:00Z"))).toBeNull();
  });

  it("is the bytes received per second since the previous sample", () => {
    const previous = { bytesTransferred: 1000, sampledAt: "2026-10-20T10:00:00.000Z", speedBps: null };
    expect(nextSpeedBps(previous, 5000, at("2026-10-20T10:00:02.000Z"))).toBe(2000);
  });

  it("smooths the speed over polls", () => {
    const previous = { bytesTransferred: 1000, sampledAt: "2026-10-20T10:00:00.000Z", speedBps: 1000 };
    // instant speed 2000 B/s, blended 30% new / 70% old
    expect(nextSpeedBps(previous, 5000, at("2026-10-20T10:00:02.000Z"))).toBeCloseTo(1300);
  });

  it("is unknown when the byte count went backwards (the transfer restarted)", () => {
    const previous = { bytesTransferred: 4000, sampledAt: "2026-10-20T10:00:00.000Z", speedBps: 1000 };
    expect(nextSpeedBps(previous, 100, at("2026-10-20T10:00:02.000Z"))).toBeNull();
  });
});

describe("nextProgressChangedAt", () => {
  const T0 = "2026-10-20T10:00:00.000Z";

  it("restarts the clock when the byte count moves", () => {
    const previous = { state: "downloading" as const, bytesTransferred: 1000, changedAt: T0 };
    expect(nextProgressChangedAt(previous, "downloading", 2000, at("2026-10-20T10:00:30.000Z"))).toBe(
      "2026-10-20T10:00:30.000Z",
    );
  });

  it("keeps the clock when the byte count is unchanged", () => {
    const previous = { state: "downloading" as const, bytesTransferred: 1000, changedAt: T0 };
    expect(nextProgressChangedAt(previous, "downloading", 1000, at("2026-10-20T10:00:30.000Z"))).toBe(T0);
  });

  it("starts the clock when a queued file begins downloading, even with no bytes yet", () => {
    const previous = { state: "queued" as const, bytesTransferred: 0, changedAt: T0 };
    expect(nextProgressChangedAt(previous, "downloading", 0, at("2026-10-20T10:05:00.000Z"))).toBe(
      "2026-10-20T10:05:00.000Z",
    );
  });
});

describe("isStalled", () => {
  const changedAt = "2026-10-20T10:00:00.000Z";

  it("is false until the byte count has been still for the whole threshold", () => {
    const justBefore = new Date(Date.parse(changedAt) + STALL_AFTER_MS - 1);
    expect(isStalled("downloading", changedAt, justBefore)).toBe(false);
    expect(isStalled("downloading", changedAt, new Date(Date.parse(changedAt) + STALL_AFTER_MS))).toBe(true);
  });

  it("is never true for a file that is not downloading, such as one queued at a peer", () => {
    expect(isStalled("queued", changedAt, at("2026-10-20T11:00:00.000Z"))).toBe(false);
    expect(isStalled("completed", changedAt, at("2026-10-20T11:00:00.000Z"))).toBe(false);
  });

  it("is false when the clock has never been started", () => {
    expect(isStalled("downloading", null, at("2026-10-20T11:00:00.000Z"))).toBe(false);
  });
});

describe("etaSecondsOf", () => {
  it("is the remaining bytes divided by the speed, rounded up", () => {
    expect(etaSecondsOf(10_000, 4_000, 1_500)).toBe(4);
    expect(etaSecondsOf(10_000, 4_000, 1_000)).toBe(6);
  });

  it("is null when the speed is unknown or zero", () => {
    expect(etaSecondsOf(10_000, 4_000, null)).toBeNull();
    expect(etaSecondsOf(10_000, 4_000, 0)).toBeNull();
  });

  it("is zero when the file is already complete", () => {
    expect(etaSecondsOf(10_000, 10_000, 1_000)).toBe(0);
  });
});

describe("poll records progress and the release detail exposes it", () => {
  let db: DatabaseSync;
  let releaseId: number;
  let transfer: SlskdTransfer;
  let telemetry: MemoryTelemetry;

  const client = (): SlskdClient =>
    ({
      getBatch: async (): Promise<SlskdBatch> => ({
        id: "batch-1",
        username: "peer",
        createdAt: "",
        transfers: [transfer],
        options: null,
      }),
    }) as unknown as SlskdClient;

  const deps = () => ({ db, client: client(), telemetry, downloadsDir: "", libraryDir: "" });

  // The same reads the routes make: pending telemetry first, then the view.
  const readDetail = async () => getReleaseDetail(db, releaseId, await readPendingTelemetry(db, telemetry));
  const readList = async () => listReleases(db, { statuses: ["downloading"], limit: 10, offset: 0 }, await readPendingTelemetry(db, telemetry));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-10-20T10:00:00.000Z"));

    db = new DatabaseSync(":memory:");
    createSchema(db);
    telemetry = createMemoryTelemetry();
    importCollection(db, {
      filename: "collection.csv",
      text: readFileSync(FIXTURE_PATH, "utf8"),
      importedAt: "2026-10-20T20:00:00.000Z",
    });
    releaseId = (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number })
      .release_id;

    const searchId = Number(
      db
        .prepare("INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 's', 'q', 'completed', ?)")
        .run(releaseId, "2026-10-20T10:00:00.000Z").lastInsertRowid,
    );
    const candidateId = Number(
      db
        .prepare(
          "INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength) VALUES (?, ?, 'peer', 'dir', 1, 10000, 'flac', 1, 'strong')",
        )
        .run(searchId, releaseId).lastInsertRowid,
    );
    const fileId = Number(
      db
        .prepare("INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (?, 'dir\\01.flac', 10000, 'flac')")
        .run(candidateId).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO downloads (release_id, candidate_file_id, transfer_id, state, slskd_batch_id, staging_dir, updated_at) VALUES (?, ?, 'tx-1', 'queued', 'batch-1', 'd', ?)",
    ).run(releaseId, fileId, "2026-10-20T10:00:00.000Z");
    // Queueing a candidate sets the release to queued. The poll only settles releases in that state or downloading.
    db.prepare("UPDATE releases SET status = 'queued' WHERE release_id = ?").run(releaseId);

    transfer = {
      id: "tx-1",
      batchId: "batch-1",
      username: "peer",
      filename: "dir\\01.flac",
      size: 10_000,
      state: "InProgress",
      bytesTransferred: 2_000,
      percentComplete: 20,
      exception: null,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    db.close();
  });

  it("stores bytes and percent, measures speed on the second poll, and reports an ETA", async () => {
    await pollDownloads(deps());
    let detail = await readDetail();
    expect(detail?.downloads[0]).toMatchObject({
      state: "downloading",
      bytesTransferred: 2_000,
      percentComplete: 20,
      speedBps: null,
      etaSeconds: null,
    });

    vi.setSystemTime(at("2026-10-20T10:00:02.000Z"));
    transfer = { ...transfer, bytesTransferred: 6_000, percentComplete: 60 };
    await pollDownloads(deps());

    detail = await readDetail();
    expect(detail?.downloads[0]).toMatchObject({
      state: "downloading",
      bytesTransferred: 6_000,
      percentComplete: 60,
      speedBps: 2_000,
      etaSeconds: 2,
    });
  });

  it("keeps progress out of SQLite: the telemetry columns are no longer written", async () => {
    await pollDownloads(deps());
    const row = db.prepare("SELECT bytes_transferred, speed_bps, progress_changed_at, slskd_state FROM downloads").get();
    expect(row).toEqual({ bytes_transferred: null, speed_bps: null, progress_changed_at: null, slskd_state: null });
    expect(telemetry.samples.get(1)).toMatchObject({ batchId: "batch-1", bytesTransferred: 2_000, slskdState: "InProgress" });
  });

  it("summarizes the progress of a release in the release list", async () => {
    await pollDownloads(deps());
    vi.setSystemTime(at("2026-10-20T10:00:02.000Z"));
    transfer = { ...transfer, bytesTransferred: 6_000, percentComplete: 60 };
    await pollDownloads(deps());

    const list = await readList();
    expect(list.items[0]?.releaseId).toBe(releaseId);
    expect(list.items[0]?.progress).toEqual({
      filesDone: 0,
      filesTotal: 1,
      bytesDone: 6_000,
      bytesTotal: 10_000,
      speedBps: 2_000,
      etaSeconds: 2,
    });
  });

  it("flags a downloading file as stalled once its bytes stop moving for two minutes", async () => {
    await pollDownloads(deps());
    vi.setSystemTime(at("2026-10-20T10:01:00.000Z"));
    await pollDownloads(deps());
    expect((await readDetail())?.downloads[0]).toMatchObject({ state: "downloading", stalled: false });

    vi.setSystemTime(at("2026-10-20T10:02:00.000Z"));
    await pollDownloads(deps());
    expect((await readDetail())?.downloads[0]).toMatchObject({ state: "downloading", stalled: true });

    vi.setSystemTime(at("2026-10-20T10:02:10.000Z"));
    transfer = { ...transfer, bytesTransferred: 4_000, percentComplete: 40 };
    await pollDownloads(deps());
    expect((await readDetail())?.downloads[0]).toMatchObject({ state: "downloading", stalled: false });
  });

  it("never flags a file that is still waiting in the peer's queue", async () => {
    transfer = { ...transfer, state: "Queued, Remotely", bytesTransferred: 0, percentComplete: 0 };
    await pollDownloads(deps());
    vi.setSystemTime(at("2026-10-20T10:10:00.000Z"));
    await pollDownloads(deps());
    expect((await readDetail())?.downloads[0]).toMatchObject({ state: "queued", stalled: false });
  });

  it("pauses stall checks while Redis is down, so no file is given up and no progress is written", async () => {
    await pollDownloads(deps());
    const cancelled: string[] = [];
    const quietClient = {
      getBatch: async (): Promise<SlskdBatch> => ({
        id: "batch-1",
        username: "peer",
        createdAt: "",
        transfers: [transfer],
        options: null,
      }),
      cancelTransfer: async (username: string, id: string) => {
        cancelled.push(`${username}/${id}`);
      },
    } as unknown as SlskdClient;

    telemetry.down = true;
    vi.setSystemTime(at("2026-10-20T10:10:00.000Z"));
    await pollDownloads({ db, client: quietClient, telemetry, downloadsDir: "", libraryDir: "" });

    expect(cancelled).toEqual([]);
    expect(db.prepare("SELECT state FROM downloads").get()).toEqual({ state: "downloading" });
    expect(await readDetail()).toMatchObject({ downloads: [{ state: "downloading", bytesTransferred: null, stalled: false }] });

    telemetry.down = false;
    await pollDownloads(deps());
    expect((await readDetail())?.downloads[0]).toMatchObject({ bytesTransferred: 2_000, stalled: false });
  });

  it("ignores a sample left by an earlier batch of the same download", async () => {
    await pollDownloads(deps());
    db.prepare("UPDATE downloads SET slskd_batch_id = 'batch-2' WHERE id = 1").run();
    vi.setSystemTime(at("2026-10-20T10:05:00.000Z"));
    transfer = { ...transfer, bytesTransferred: 2_000 };
    const newBatchClient = {
      getBatch: async (): Promise<SlskdBatch> => ({
        id: "batch-2",
        username: "peer",
        createdAt: "",
        transfers: [transfer],
        options: null,
      }),
    } as unknown as SlskdClient;

    // The old sample is still in Redis, but it belongs to batch-1, so the new batch starts its clock now.
    expect(telemetryFor(await readPendingTelemetry(db, telemetry), 1, "batch-2")).toBeNull();
    await pollDownloads({ db, client: newBatchClient, telemetry, downloadsDir: "", libraryDir: "" });
    expect(telemetry.samples.get(1)?.progressChangedAt).toBe("2026-10-20T10:05:00.000Z");
  });

  it("clears speed and ETA once the file is complete", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "progress-test-"));
    try {
      // The finished track has to be where the staging row says it is, or the poll fails it as lost on disk.
      mkdirSync(join(tmp, "d"), { recursive: true });
      writeFileSync(join(tmp, "d", "01.flac"), "audio");
      await pollDownloads({ db, client: client(), telemetry, downloadsDir: tmp, libraryDir: join(tmp, "library") });
      vi.setSystemTime(at("2026-10-20T10:00:02.000Z"));
      transfer = { ...transfer, state: "Completed, Succeeded", bytesTransferred: 10_000, percentComplete: 100 };
      await pollDownloads({ db, client: client(), telemetry, downloadsDir: tmp, libraryDir: join(tmp, "library") });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    const detail = await readDetail();
    expect(detail?.downloads[0]).toMatchObject({ state: "completed", speedBps: null, etaSeconds: null });
  });
});
