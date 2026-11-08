import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import { createSchema } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { reSearchLowQualityDaily } from "../src/search/re-search-low-quality.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("re-search of below-floor releases at the first boot of a day", () => {
  let db: DatabaseSync;
  let fake: FakeSlskd;
  let runner: BatchRunner;

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
    fake = await startFakeSlskd({ respond: albumFor, downloadsDir: "/tmp" });
    runner = createBatchRunner({
      db,
      batchSize: 25,
      concurrency: 2,
      search: {
        client: createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, rateLimitBackoffMs: 5 }),
        searchTimeoutMs: 1000,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
      },
    });
  });

  afterEach(async () => {
    await fake.close();
    db.close();
  });

  // A release waiting with one candidate, and a floor of FLAC that the candidate sits below.
  const seedLowQuality = (): number => {
    const releaseId = (
      db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number }
    ).release_id;
    const searchId = Number(
      db
        .prepare(
          "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 'seed', 'q', 'completed', '2026-10-21T00:00:00.000Z')",
        )
        .run(releaseId).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength)
       VALUES (?, ?, 'peer', 'dir', 1, 1000, 'mp3_low', 1, 'strong')`,
    ).run(searchId, releaseId);
    db.prepare("UPDATE releases SET status = 'candidates_found' WHERE release_id = ?").run(releaseId);
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality_floor', 'flac')").run();
    return releaseId;
  };

  const waitForSearches = async (releaseId: number): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const status = (
        db.prepare("SELECT status FROM releases WHERE release_id = ?").get(releaseId) as { status: string }
      ).status;
      const queue = runner.summary();
      if (!["search_queued", "searching"].includes(status) && queue.running === null && queue.queued === 0) return;
      await sleep(10);
    }
    throw new Error("the re-search did not finish");
  };

  it("searches a below-floor release again, and only once that day", async () => {
    const releaseId = seedLowQuality();

    expect(reSearchLowQualityDaily(db, runner, new Date("2026-11-08T08:00:00.000Z"))).toBe(1);
    await waitForSearches(releaseId);
    // A second search row is the re-search: the seeded one is the original.
    expect(
      (db.prepare("SELECT COUNT(*) AS n FROM searches WHERE release_id = ?").get(releaseId) as { n: number }).n,
    ).toBe(2);

    // Same day, another boot: nothing queued.
    expect(reSearchLowQualityDaily(db, runner, new Date("2026-11-08T21:00:00.000Z"))).toBe(0);
    expect(
      (db.prepare("SELECT COUNT(*) AS n FROM searches WHERE release_id = ?").get(releaseId) as { n: number }).n,
    ).toBe(2);
  });

  it("leaves a release alone when it has a candidate at or above the floor", async () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality_floor', 'flac')").run();
    const releaseId = (
      db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number }
    ).release_id;
    const searchId = Number(
      db
        .prepare(
          "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 'seed', 'q', 'completed', '2026-10-21T00:00:00.000Z')",
        )
        .run(releaseId).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength)
       VALUES (?, ?, 'peer', 'dir', 1, 1000, 'flac', 1, 'strong')`,
    ).run(searchId, releaseId);
    db.prepare("UPDATE releases SET status = 'candidates_found' WHERE release_id = ?").run(releaseId);

    expect(reSearchLowQualityDaily(db, runner, new Date("2026-11-08T08:00:00.000Z"))).toBe(0);
    expect(
      (db.prepare("SELECT COUNT(*) AS n FROM searches WHERE release_id = ?").get(releaseId) as { n: number }).n,
    ).toBe(1);
  });
});
