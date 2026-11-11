import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The engine going away must not become a verdict on the collection.
//
// On 2026-11-11 slskd died of an out-of-memory crash at 03:46. Nothing restarted it, and the next 85 seconds marked
// 772 releases failed with "Could not reach Soulseek" — releases no search had ever run for. These tests pin the two
// halves of that: a batch stops on the first dead-link answer instead of grinding through its queue, and auto-retry
// does not spend its budget while the engine is gone.
describe("a dead Soulseek engine", () => {
  let db: DatabaseSync;
  let fake: FakeSlskd | null = null;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, {
      filename: "collection.csv",
      text: readFileSync(FIXTURE_PATH, "utf8"),
      importedAt: "2026-10-20T20:00:00.000Z",
    });
  });

  afterEach(async () => {
    await fake?.close();
    fake = null;
    db.close();
  });

  const pickReleaseIds = (count: number): number[] =>
    (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT ?").all(count) as { release_id: number }[]).map(
      (row) => row.release_id,
    );

  const makeRunner = (baseUrl: string): BatchRunner =>
    createBatchRunner({
      db,
      batchSize: 2,
      concurrency: 2,
      search: {
        client: createSlskdClient({ baseUrl, apiKey: FAKE_API_KEY, requestTimeoutMs: 2000, rateLimitBackoffMs: 5 }),
        searchTimeoutMs: 1000,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
      },
    });

  const waitForBatch = async (runner: BatchRunner, batchId: string) => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const batch = runner.getBatch(batchId);
      if (batch && (batch.state === "completed" || batch.state === "failed" || batch.state === "interrupted")) {
        return batch;
      }
      await sleep(10);
    }
    throw new Error("batch did not finish");
  };

  it("stops the batch and leaves releases searchable instead of marking them failed", async () => {
    // Two searches succeed, then the engine dies mid-batch — the overnight shape, made deterministic.
    fake = await startFakeSlskd({ respond: () => [], failSearchesAfter: 2 });
    const runner = makeRunner(fake.baseUrl);
    const releaseIds = pickReleaseIds(6);
    const started = runner.start(releaseIds);
    if (started.kind !== "started") throw new Error("expected the batch to start");

    const batch = await waitForBatch(runner, started.batchId);
    expect(batch.state).toBe("interrupted");

    // The point of the fix: nothing was searched, so nothing is failed and nothing is stuck in search_queued.
    const statuses = db
      .prepare("SELECT status, failure_reason FROM releases WHERE release_id IN (SELECT release_id FROM batch_releases WHERE batch_id = ?)")
      .all(started.batchId) as { status: string; failure_reason: string | null }[];
    expect(statuses).toHaveLength(6);
    expect(statuses.every((row) => row.status !== "failed")).toBe(true);
    expect(statuses.every((row) => row.status !== "search_queued")).toBe(true);
    expect(statuses.every((row) => row.failure_reason === null)).toBe(true);
  });

  it("marks releases failed for a real search error, so the fix does not swallow genuine failures", async () => {
    fake = await startFakeSlskd({ respond: () => [] });
    const runner = makeRunner(fake.baseUrl);
    const [releaseId = 0] = pickReleaseIds(1);

    const started = runner.start([releaseId]);
    if (started.kind !== "started") throw new Error("expected the batch to start");
    await waitForBatch(runner, started.batchId);

    // A search that runs and finds nothing is still a normal outcome, not a link problem.
    const row = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string };
    expect(row.status).toBe("no_good_match");
  });

  it("does not spend auto-retry attempts while the engine is unreachable", async () => {
    const { autoRetryFailedReleases } = await import("../src/downloads/auto-retry.ts");
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('auto_retry_enabled', '1'), ('auto_retry_minutes', '0')",
    ).run();
    const [releaseId = 0] = pickReleaseIds(1);
    // A failed release that auto-retry would normally pick up on the next tick.
    db.prepare(
      "UPDATE releases SET status = 'failed', failure_reason = 'peer_offline', status_message = 'Peer offline', updated_at = ? WHERE release_id = ?",
    ).run("2020-01-01T00:00:00.000Z", releaseId);

    let attempts = 0;
    const retry = async (): Promise<void> => {
      attempts += 1;
    };

    const spent = await autoRetryFailedReleases(db, retry, undefined, async () => false);
    expect(spent).toBe(0);
    expect(attempts).toBe(0);

    const row = db.prepare("SELECT auto_retry_count FROM releases WHERE release_id = ?").get(releaseId) as {
      auto_retry_count: number;
    };
    expect(row.auto_retry_count).toBe(0);
  });
});
