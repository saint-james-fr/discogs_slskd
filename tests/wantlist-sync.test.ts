import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { createFakeDiscogsClient, wantItem } from "./helpers/fake-discogs.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";
import { removeWant, syncWantlist } from "../src/discogs/sync-wantlist.ts";
import type { AutoHuntOrchestrator } from "../src/auto-hunt/orchestrator.ts";
import { saveAutoHuntSettings, loadAutoHuntSettings } from "../src/settings/auto-hunt-settings.ts";
import { effectiveAutoHuntFilter, selectIdsForHuntStatuses } from "../src/auto-hunt/eligibility.ts";

const config: AppConfig = {
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 30_000,
  slskd: null,
  downloadsDir: "",
  incompleteDir: "",
  libraryDir: "",
  discogs: null,
};

// The orchestrator's shape, read straight from the settings the route writes. The route only needs it to answer
// with a snapshot, so the engines behind it stay out of this test.
const fakeOrchestrator = (db: DatabaseSync): AutoHuntOrchestrator => ({
  snapshot: async () => ({
    ...loadAutoHuntSettings(db),
    counts: { needSearch: 0, searching: 0, needDownload: 0, transferring: 0, diskBlocking: false, pathsBlocking: false },
    scopeTotal: 0,
    pausedReason: null,
    phase: "off" as const,
  }),
  onBoot: () => {},
  onEnabledTurnedOn: () => {},
  onEnabledTurnedOff: () => ({ flushedReleases: 0, cancelledBatches: 0, removedReleases: 0 }),
  onReleaseSearchSettled: () => {},
  maybeTopUpHunts: () => {},
  maybeSweepDownloads: () => {},
  onDownloadPollTick: () => {},
});

const freshDb = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  createSchema(db);
  return db;
};

const wantDate = (db: DatabaseSync, releaseId: number): string | null =>  (db.prepare("SELECT wantlist_added_at FROM releases WHERE release_id = ?").get(releaseId) as
    | { wantlist_added_at: string | null }
    | undefined)?.wantlist_added_at ?? null;

const inCollection = (db: DatabaseSync, releaseId: number): number =>
  (db.prepare("SELECT in_collection FROM releases WHERE release_id = ?").get(releaseId) as { in_collection: number })
    .in_collection;

describe("wantlist sync", () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = freshDb();
  });

  it("adds a want as its own row, marked out of the collection", async () => {
    const client = createFakeDiscogsClient({
      wantlistPages: [[wantItem(500, "Kerri Chandler", "Track 1", "2025-03-14T09:00:00-07:00")]],
    });
    const summary = await syncWantlist(db, { client });

    expect(summary.added).toBe(1);
    expect(wantDate(db, 500)).toBe("2025-03-14 09:00:00");
    // A want is not a record the user holds. This is the flag every collection count reads.
    expect(inCollection(db, 500)).toBe(0);
  });

  it("collapses a record that is both owned and wanted into one row with both flags", async () => {
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, in_collection, created_at, updated_at)
       VALUES (700, 'CAT', 'Slam Mode', 'slam mode', 'Umri', 'not_searched', 1, '2026-01-01', '2026-01-01')`,
    ).run();

    const client = createFakeDiscogsClient({
      wantlistPages: [[wantItem(700, "Slam Mode", "Umri", "2025-01-01T00:00:00-08:00")]],
    });
    const summary = await syncWantlist(db, { client });

    expect(summary.added).toBe(0);
    expect(summary.moved).toBe(1);
    expect(wantDate(db, 700)).toBe("2025-01-01 00:00:00");
    expect(inCollection(db, 700)).toBe(1);
  });

  it("clears the flag on a want Discogs no longer lists, keeping the row", async () => {
    // One page, so the walk completes and clearing is allowed. A routine run that stops at a settled page one
    // deliberately clears nothing (see the early-stop test below).
    const first = createFakeDiscogsClient({
      wantlistPages: [[wantItem(800, "A", "One", "2025-01-01T00:00:00-08:00"), wantItem(801, "B", "Two", "2025-01-02T00:00:00-08:00")]],
    });
    await syncWantlist(db, { client: first });
    expect(wantDate(db, 801)).not.toBeNull();

    // Discogs now lists only the first one, still on one page.
    const second = createFakeDiscogsClient({
      wantlistPages: [[wantItem(800, "A", "One", "2025-01-01T00:00:00-08:00")]],
    });
    const summary = await syncWantlist(db, { client: second });

    expect(summary.removed).toBe(1);
    expect(wantDate(db, 801)).toBeNull();
    // The row survives: it may hold candidates or files.
    expect(db.prepare("SELECT 1 FROM releases WHERE release_id = 801").get()).toBeDefined();
  });

  // A routine run stops at a settled page one and must not use that as evidence about pages it never read: doing so
  // would clear every want deeper in the list. Only a full walk may clear.
  it("never clears on a routine run that stopped at a settled page one", async () => {
    const client = createFakeDiscogsClient({
      wantlistPages: [
        [wantItem(1401, "A", "One", "2025-01-01T00:00:00-08:00")],
        [wantItem(1402, "B", "Two", "2025-01-02T00:00:00-08:00")],
      ],
    });
    await syncWantlist(db, { client });

    const routine = await syncWantlist(db, { client });
    expect(routine.requests).toBe(1);
    expect(routine.removed).toBe(0);
    // Page two was never read, so its want is untouched rather than cleared.
    expect(wantDate(db, 1402)).toBe("2025-01-02 00:00:00");
  });

  it("follows a want whose date moved, rather than keeping the old one", async () => {
    const first = createFakeDiscogsClient({
      wantlistPages: [[wantItem(900, "A", "One", "2025-01-01T00:00:00-08:00")]],
    });
    await syncWantlist(db, { client: first });
    const second = createFakeDiscogsClient({
      wantlistPages: [[wantItem(900, "A", "One", "2026-06-01T00:00:00-08:00")]],
    });
    const summary = await syncWantlist(db, { client: second });
    expect(summary.moved).toBe(1);
    expect(wantDate(db, 900)).toBe("2026-06-01 00:00:00");
  });

  // The sharp edge: a settled page 1 ends the walk, so the walk must not be what decides a deeper want is gone —
  // and when page 1 is NOT settled, the walk must continue and see page 2.
  it("keeps walking past page one when page one lost an item's flag", async () => {
    const first = createFakeDiscogsClient({
      wantlistPages: [
        [wantItem(1001, "A", "One", "2025-01-01T00:00:00-08:00")],
        [wantItem(1002, "B", "Two", "2025-01-02T00:00:00-08:00")],
      ],
    });
    await syncWantlist(db, { client: first });

    // Page one's want carries a new date, so page one is not settled and the walk must reach page two.
    const second = createFakeDiscogsClient({
      wantlistPages: [
        [wantItem(1001, "A", "One", "2025-09-09T00:00:00-08:00")],
        [wantItem(1002, "B", "Two", "2026-02-02T00:00:00-08:00")],
      ],
    });
    const summary = await syncWantlist(db, { client: second });
    expect(summary.requests).toBe(2);
    expect(wantDate(db, 1001)).toBe("2025-09-09 00:00:00");
    expect(wantDate(db, 1002)).toBe("2026-02-02 00:00:00");
  });

  // And the stop itself: a fully settled page one ends the walk on one request, which is why the sweep trusts
  // "settled page one" only for the CLEARING decision — a want removed deeper in the list is found by `full`.
  it("stops at page one when page one is settled, and full finds the rest", async () => {
    const first = createFakeDiscogsClient({
      wantlistPages: [
        [wantItem(1001, "A", "One", "2025-01-01T00:00:00-08:00")],
        [wantItem(1002, "B", "Two", "2025-01-02T00:00:00-08:00")],
      ],
    });
    await syncWantlist(db, { client: first });

    const second = createFakeDiscogsClient({
      wantlistPages: [
        [wantItem(1001, "A", "One", "2025-01-01T00:00:00-08:00")],
        [wantItem(1002, "B", "Two", "2026-02-02T00:00:00-08:00")],
      ],
    });
    const fast = await syncWantlist(db, { client: second });
    expect(fast.requests).toBe(1);
    expect(wantDate(db, 1002)).toBe("2025-01-02 00:00:00");

    const thorough = await syncWantlist(db, { client: second, full: true });
    expect(thorough.requests).toBe(2);
    expect(wantDate(db, 1002)).toBe("2026-02-02 00:00:00");
  });

  it("walks every page when full is set", async () => {
    const client = createFakeDiscogsClient({
      wantlistPages: [
        [wantItem(1101, "A", "One", "2025-01-01T00:00:00-08:00")],
        [wantItem(1102, "B", "Two", "2025-01-02T00:00:00-08:00")],
      ],
    });
    await syncWantlist(db, { client });
    // Second run, settled: one page is enough.
    const settled = await syncWantlist(db, { client });
    expect(settled.requests).toBe(1);
    const full = await syncWantlist(db, { client, full: true });
    expect(full.requests).toBe(2);
  });

  it("does not count a fresh want as both added and moved", async () => {
    const client = createFakeDiscogsClient({
      wantlistPages: [[wantItem(1500, "A", "One", "2025-01-01T00:00:00-08:00"), wantItem(1501, "B", "Two", "2025-01-02T00:00:00-08:00")]],
    });
    const summary = await syncWantlist(db, { client });
    expect(summary.added).toBe(2);
    expect(summary.moved).toBe(0);
    expect(summary.unchanged).toBe(0);
    // Both rows carry their date, so the next run sees them as settled.
    expect(wantDate(db, 1500)).toBe("2025-01-01 00:00:00");
    expect(wantDate(db, 1501)).toBe("2025-01-02 00:00:00");
  });

  it("lists touch ids without a stored tracklist, for the capped backfill", async () => {
    const client = createFakeDiscogsClient({
      wantlistPages: [[wantItem(1200, "A", "One", "2025-01-01T00:00:00-08:00")]],
    });
    const summary = await syncWantlist(db, { client });
    expect(summary.withoutTracklist).toEqual([1200]);
  });

  it("removes a want locally and stays idempotent", async () => {
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, in_collection,
                             wantlist_added_at, created_at, updated_at)
       VALUES (1300, '', 'A', 'a', 'One', 'not_searched', 0, '2025-01-01 00:00:00', '2026-01-01', '2026-01-01')`,
    ).run();
    expect(removeWant(db, 1300)).toBe(true);
    expect(wantDate(db, 1300)).toBeNull();
    expect(removeWant(db, 1300)).toBe(true);
    expect(removeWant(db, 999999)).toBe(false);
  });
});

describe("auto hunt wantlist scope", () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = freshDb();
    // One owned unsearched record and one pure want, both huntable.
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, in_collection, created_at, updated_at)
       VALUES (1, 'A', 'Owned', 'owned', 'Record', 'not_searched', 1, '2026-01-01', '2026-01-01')`,
    ).run();
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, in_collection,
                             wantlist_added_at, created_at, updated_at)
       VALUES (2, 'B', 'Wanted', 'wanted', 'Record', 'not_searched', 0, '2025-01-01 00:00:00', '2026-01-01', '2026-01-01')`,
    ).run();
  });

  it("hunts only the collection while the toggle is off", () => {
    const settings = loadAutoHuntSettings(db);
    expect(settings.includeWantlist).toBe(false);
    const { ids } = selectIdsForHuntStatuses(db, effectiveAutoHuntFilter(settings), 10);
    expect(ids).toEqual([1]);
  });

  it("hunts the wantlist once the toggle is on", () => {
    saveAutoHuntSettings(db, { includeWantlist: true });
    const settings = loadAutoHuntSettings(db);
    expect(settings.includeWantlist).toBe(true);
    const { ids } = selectIdsForHuntStatuses(db, effectiveAutoHuntFilter(settings), 10);
    expect(ids.sort()).toEqual([1, 2]);
  });

  it("never stores the scope inside the saved filter", () => {
    saveAutoHuntSettings(db, { filter: { statuses: ["not_searched"] }, includeWantlist: true });
    expect(loadAutoHuntSettings(db).filter.wantlist).toBeUndefined();
  });

  // The setting survives the API path, and a filter change is still refused while Auto is running — the toggle is
  // a scope, so it must not inherit that refusal (R25).
  it("accepts the toggle over the API while auto is on", async () => {
    saveAutoHuntSettings(db, { enabled: true });
    const app = buildApp(db, { config, telemetry: createMemoryTelemetry(), autoHunt: fakeOrchestrator(db) });
    await app.ready();
    try {
      const toggle = await app.inject({
        method: "PATCH",
        url: "/api/auto-hunt",
        payload: { includeWantlist: true },
      });
      expect(toggle.statusCode).toBe(200);
      expect(loadAutoHuntSettings(db).includeWantlist).toBe(true);

      const filter = await app.inject({
        method: "PATCH",
        url: "/api/auto-hunt",
        payload: { filter: { statuses: ["not_searched"] } },
      });
      expect(filter.statusCode).toBe(400);
      expect(loadAutoHuntSettings(db).includeWantlist).toBe(true);
    } finally {
      await app.close();
    }
  });
});
