import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { autoHuntCounts, selectIdsForHuntStatuses } from "../src/auto-hunt/eligibility.ts";
import { createAutoHuntOrchestrator } from "../src/auto-hunt/orchestrator.ts";
import type { FreeSpaceReader } from "../src/downloads/disk-guard.ts";
import { listFacetSummary, listReleases, releaseIdsForListPage } from "../src/releases/list-releases.ts";
import type { Telemetry } from "../src/downloads/telemetry-store.ts";
import { createSchema, DOWNLOAD_STATE, RELEASE_STATUS } from "../src/db/schema.ts";
import { coverCompletedRows } from "../src/downloads/reconcile-completed.ts";
import { selectionWhere } from "../src/releases/list-releases.ts";

const COLLECTION_SIZE = 50_000;

const seedCollection = (db: DatabaseSync, count: number): void => {
  const now = "2026-01-01T00:00:00.000Z";
  const insert = db.prepare(
    `INSERT INTO releases (
      release_id, catalog_number, artist, artist_normalized, title, status, in_collection, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  db.exec("BEGIN");
  for (let id = 1; id <= count; id += 1) {
    const artist = `Artist ${String(id).padStart(6, "0")}`;
    insert.run(id, `CAT-${id}`, artist, artist, `Album ${id}`, RELEASE_STATUS.not_searched, now, now);
  }
  db.exec("COMMIT");
};

const timeMs = (run: () => void): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

const explainText = (db: DatabaseSync, sql: string, ...params: (string | number)[]): string =>
  (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[])
    .map((row) => row.detail)
    .join("\n");

/** What GET /api/auto-hunt did before autoHuntCounts used COUNT-only for needSearch. */
const legacySnapshotNeedSearch = (db: DatabaseSync): number =>
  selectIdsForHuntStatuses(db, {}, Number.MAX_SAFE_INTEGER).total;

describe("perf: auto hunt snapshot volume checks", () => {
  it("reads each configured volume at most once per GET /api/auto-hunt", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedCollection(db, 50);
    let statfsCalls = 0;
    const read: FreeSpaceReader = (dir) => {
      statfsCalls += 1;
      return { freeBytes: 50 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 };
    };
    const dirs = { downloadsDir: "/tmp/ds-dl", libraryDir: "/tmp/ds-lib" };
    const orchestrator = createAutoHuntOrchestrator({
      db,
      getRunner: () => null,
      getDownloads: () => null,
      dirs,
      incompleteDir: "/tmp/ds-inc",
      freeSpace: read,
    });
    statfsCalls = 0;
    orchestrator.snapshot();
    // One stat per reachable path (downloads, incomplete, library) plus one per disk-space volume.
    expect(statfsCalls).toBeLessThanOrEqual(5);
  });
});

describe("perf: auto hunt snapshot (50k releases)", () => {
  it("COUNT-only needSearch matches the old total without materializing every id", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedCollection(db, COLLECTION_SIZE);

    expect(autoHuntCounts(db, {}).needSearch).toBe(COLLECTION_SIZE);
    expect(legacySnapshotNeedSearch(db)).toBe(COLLECTION_SIZE);
  });

  it("autoHuntCounts is much faster than loading every matching release id", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedCollection(db, COLLECTION_SIZE);

    let legacyIds = 0;
    const legacyMs = timeMs(() => {
      const { ids, total } = selectIdsForHuntStatuses(db, {}, Number.MAX_SAFE_INTEGER);
      legacyIds = ids.length;
      expect(total).toBe(COLLECTION_SIZE);
    });
    const countsMs = timeMs(() => {
      expect(autoHuntCounts(db, {}).needSearch).toBe(COLLECTION_SIZE);
    });

    expect(legacyIds).toBe(COLLECTION_SIZE);
    expect(countsMs).toBeLessThan(legacyMs / 5);
    expect(countsMs).toBeLessThan(25);
  });
});

describe("perf: release indexes", () => {
  it("hunt id query uses the in_collection + sort index", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedCollection(db, 500);
    const { where, params } = selectionWhere({ statuses: [RELEASE_STATUS.not_searched] });
    const plan = explainText(
      db,
      `SELECT release_id FROM releases ${where}
       ORDER BY artist_normalized COLLATE NOCASE, title COLLATE NOCASE, release_id
       LIMIT 2000`,
      ...params,
    );
    expect(plan).toMatch(/releases_in_collection_(status|sort)_idx|USING INDEX/);
  });

  it("need-search COUNT uses an index on in_collection and status", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedCollection(db, 500);
    const { where, params } = selectionWhere({
      statuses: [RELEASE_STATUS.not_searched, RELEASE_STATUS.no_good_match, RELEASE_STATUS.failed],
    });
    const plan = explainText(db, `SELECT COUNT(*) AS n FROM releases ${where}`, ...params);
    expect(plan).not.toMatch(/SCAN releases/);
    expect(plan).toMatch(/releases_in_collection_status_idx|USING (COVERING )?INDEX/);
  });
});

describe("perf: bounded auto-hunt top-up", () => {
  it("a capped id fetch does less work than materializing the full backlog", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedCollection(db, COLLECTION_SIZE);

    const cappedMs = timeMs(() => {
      const { ids, total } = selectIdsForHuntStatuses(db, {}, 2_000);
      expect(total).toBe(COLLECTION_SIZE);
      expect(ids).toHaveLength(2_000);
    });
    const fullMs = timeMs(() => {
      const { ids, total } = selectIdsForHuntStatuses(db, {}, COLLECTION_SIZE);
      expect(total).toBe(COLLECTION_SIZE);
      expect(ids).toHaveLength(COLLECTION_SIZE);
    });

    expect(cappedMs).toBeLessThan(fullMs * 0.5);
  });
});

describe("perf: facet summary", () => {
  it("matches listReleases facets and total without row hydration", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedCollection(db, 500);
    const query = { limit: 1, offset: 0, includeFacets: true };
    const summary = listFacetSummary(db, query);
    const full = listReleases(db, query, new Map<number, Telemetry>());
    expect(summary.total).toBe(full.total);
    expect(summary.collectionTotal).toBe(full.collectionTotal);
    expect(summary.decadeCounts).toEqual(full.decadeCounts);
    expect(summary.genreCounts).toEqual(full.genreCounts);
    expect(summary.styleCounts).toEqual(full.styleCounts);
  });
});

describe("perf: list page release ids", () => {
  it("matches the hydrated page for a simple filter", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seedCollection(db, 120);
    const query = { limit: 25, offset: 10, includeFacets: false };
    const ids = releaseIdsForListPage(db, query);
    const page = listReleases(db, query, new Map());
    expect(ids).toEqual(page.items.map((row) => row.releaseId));
  });
});

describe("perf: poll-time coverCompletedRows", () => {
  it("does not walk completed downloads on already-downloaded releases", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-01-01T00:00:00.000Z";
    db.exec("BEGIN");
    for (let id = 1; id <= 200; id += 1) {
      db.prepare(
        `INSERT INTO releases (
          release_id, catalog_number, artist, artist_normalized, title, status, in_collection, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(id, `C-${id}`, `A ${id}`, `A ${id}`, `T ${id}`, RELEASE_STATUS.downloaded, now, now);
      db.prepare(
        `INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at, finished_at)
         VALUES (?, ?, ?, 'q', 'completed', ?, ?)`,
      ).run(id, id, `s-${id}`, now, now);
      db.prepare(
        `INSERT INTO candidates (
          id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength
        ) VALUES (?, ?, ?, 'peer', 'dir', 1, 1, 'flac', 1, 'album')`,
      ).run(id, id, id);
      db.prepare(
        `INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension) VALUES (?, ?, ?, 1, 'flac')`,
      ).run(id, id, `${id}.flac`);
      db.prepare(
        `INSERT INTO downloads (id, release_id, candidate_file_id, state, staging_dir, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(id, id, id, DOWNLOAD_STATE.completed, `release-${id}/batch`, now);
    }
    db.exec("COMMIT");

    const deps = {
      db,
      downloadsDir: "/tmp/unused",
      libraryDir: "/tmp/unused",
      client: null as never,
      telemetry: null as never,
      clock: null as never,
    };
    const ms = timeMs(() => {
      expect(coverCompletedRows(deps)).toEqual([]);
    });
    expect(ms).toBeLessThan(25);
  });
});
