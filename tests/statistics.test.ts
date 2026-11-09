import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import { FAILURE_REASON } from "../src/releases/failure-reason.ts";
import {
  buildStatisticsSnapshot,
  NO_GENRE_LABEL,
} from "../src/statistics/build-statistics-snapshot.ts";

const now = "2026-01-01T00:00:00.000Z";

const seedRelease = (
  db: DatabaseSync,
  releaseId: number,
  status: string,
  genres: string | null,
): void => {
  db.prepare(
    `INSERT INTO releases (
      release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, in_collection, genres
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  ).run(releaseId, `CAT-${releaseId}`, "Artist", "artist", `Album ${releaseId}`, status, now, now, genres);
};

describe("buildStatisticsSnapshot", () => {
  it("aggregates funnel, genre rows and failure breakdown for the collection", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedRelease(db, 1, RELEASE_STATUS.downloaded, '["Electronic"]');
    seedRelease(db, 2, RELEASE_STATUS.downloaded, '["Electronic","Jazz"]');
    seedRelease(db, 3, RELEASE_STATUS.failed, '["Jazz"]');
    seedRelease(db, 4, RELEASE_STATUS.not_searched, null);
    db.prepare("UPDATE releases SET failure_reason = ? WHERE release_id = 3").run(FAILURE_REASON.stall);

    const searchId = Number(
      db
        .prepare(
          `INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at)
           VALUES (1, 's', 'q', 'completed', 1, ?, ?)`,
        )
        .run(now, now).lastInsertRowid,
    );
    const candidateId = Number(
      db
        .prepare(
          `INSERT INTO candidates (
            search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier,
            score, match_strength, is_chosen
          ) VALUES (?, 1, 'peer', 'dir', 1, 1, 'flac', 1, 'strict', 1)`,
        )
        .run(searchId).lastInsertRowid,
    );
    void candidateId;

    const snapshot = buildStatisticsSnapshot(db);
    expect(snapshot.enrichment.total).toBe(4);
    expect(snapshot.funnel[RELEASE_STATUS.downloaded]).toBe(2);
    expect(snapshot.funnel[RELEASE_STATUS.failed]).toBe(1);
    expect(snapshot.funnel[RELEASE_STATUS.not_searched]).toBe(1);
    expect(snapshot.rates.downloadedPct).toBe(50);
    expect(snapshot.rates.huntedPct).toBe(75);
    expect(snapshot.rates.failedCount).toBe(1);
    expect(snapshot.rates.failedOfHuntedPct).toBeCloseTo(33.3, 1);
    expect(snapshot.rates.noGoodMatchCount).toBe(0);

    const electronic = snapshot.genres.find((row) => row.genre === "Electronic");
    expect(electronic).toEqual({
      genre: "Electronic",
      inCollection: 2,
      downloaded: 2,
      failed: 0,
      noGoodMatch: 0,
      inProgress: 0,
      notSearched: 0,
      gotPct: 100,
    });

    const jazz = snapshot.genres.find((row) => row.genre === "Jazz");
    expect(jazz?.inCollection).toBe(2);
    expect(jazz?.downloaded).toBe(1);
    expect(jazz?.failed).toBe(1);
    expect(jazz?.gotPct).toBe(50);

    expect(snapshot.genres.some((row) => row.genre === NO_GENRE_LABEL)).toBe(true);

    expect(snapshot.failures.searchErrors).toBe(1);
    expect(snapshot.failures.downloadErrors).toBe(0);
    expect(snapshot.failures.byReason).toEqual([{ reason: FAILURE_REASON.stall, count: 1 }]);

    expect(snapshot.qualityTiers).toEqual([{ tier: "flac", count: 1 }]);

    db.close();
  });

  it("excludes manual rows that are not in the collection", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedRelease(db, 1, RELEASE_STATUS.downloaded, '["Rock"]');
    db.prepare("UPDATE releases SET in_collection = 0 WHERE release_id = 1").run();

    const snapshot = buildStatisticsSnapshot(db);
    expect(snapshot.enrichment.total).toBe(0);
    expect(snapshot.funnel[RELEASE_STATUS.downloaded]).toBe(0);

    db.close();
  });
});
