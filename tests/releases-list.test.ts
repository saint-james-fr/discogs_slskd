import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import { listReleases } from "../src/releases/list-releases.ts";

const seedRelease = (db: DatabaseSync, releaseId: number, artist: string, status: string): void => {
  const now = "2026-01-01T00:00:00.000Z";
  db.prepare(
    `INSERT INTO releases (
      release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(releaseId, `CAT-${releaseId}`, artist, artist.toLowerCase(), `Album ${releaseId}`, status, now, now);
};

describe("listReleases page query", () => {
  it("exposes last search and hasCandidates without scanning the whole collection", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    for (let id = 1; id <= 120; id += 1) {
      seedRelease(db, id, `Artist ${String(id).padStart(3, "0")}`, RELEASE_STATUS.not_searched);
    }
    seedRelease(db, 200, "Probe", RELEASE_STATUS.candidates_found);
    const searchId = Number(
      db
        .prepare(
          `INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at)
           VALUES (200, 'x', 'probe query', 'completed', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
        )
        .run().lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO candidates (
        search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier,
        score, match_strength
      ) VALUES (?, 200, 'peer', 'dir', 1, 1, 'flac', 1, 'strict')`,
    ).run(searchId);

    const page = listReleases(
      db,
      { status: RELEASE_STATUS.candidates_found, limit: 10, offset: 0 },
      new Map(),
    );
    const probe = page.items.find((item) => item.releaseId === 200);
    expect(probe?.lastSearchQuery).toBe("probe query");
    expect(probe?.hasCandidates).toBe(true);
  });

  it("omits facet counts when includeFacets is false", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedRelease(db, 1, "One", RELEASE_STATUS.not_searched);
    db.prepare("UPDATE releases SET genres = ? WHERE release_id = 1").run('["Electronic"]');

    const withFacets = listReleases(db, { limit: 10, offset: 0, includeFacets: true }, new Map());
    const withoutFacets = listReleases(db, { limit: 10, offset: 0, includeFacets: false }, new Map());

    expect(Object.keys(withFacets.genreCounts).length).toBeGreaterThan(0);
    expect(withoutFacets.genreCounts).toEqual({});
    expect(withoutFacets.styleCounts).toEqual({});
    expect(withoutFacets.decadeCounts).toEqual({});
    expect(withFacets.counts).toEqual(withoutFacets.counts);
  });

  it("lists a large in-memory collection within a generous time budget", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    for (let id = 1; id <= 250; id += 1) {
      seedRelease(
        db,
        id,
        `Artist ${String(id).padStart(3, "0")}`,
        id % 7 === 0 ? RELEASE_STATUS.candidates_found : RELEASE_STATUS.not_searched,
      );
      if (id % 7 === 0) {
        const searchId = Number(
          db
            .prepare(
              `INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at)
               VALUES (?, 's', 'q', 'completed', 0, '2026-01-01T00:00:00.000Z')`,
            )
            .run(id).lastInsertRowid,
        );
        db.prepare(
          `INSERT INTO candidates (
            search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier,
            score, match_strength
          ) VALUES (?, ?, 'peer', 'dir', 1, 1, 'mp3_320', 1, 'strict')`,
        ).run(searchId, id);
      }
    }

    const started = performance.now();
    const page = listReleases(db, { limit: 100, offset: 0 }, new Map());
    const elapsed = performance.now() - started;
    expect(page.items).toHaveLength(100);
    expect(elapsed).toBeLessThan(200);
  });
});
