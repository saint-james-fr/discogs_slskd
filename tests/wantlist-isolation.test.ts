import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { createSchema } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { parseCollectionCsv } from "../src/import/parse-collection-csv.ts";
import type { AppConfig } from "../src/config.ts";
import { syncWantlist } from "../src/discogs/sync-wantlist.ts";
import { selectReleaseIds } from "../src/releases/select-releases.ts";
import { createFakeDiscogsClient, wantItem } from "./helpers/fake-discogs.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const FIXTURE_RECORDS = parseCollectionCsv(fixtureText).records;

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

type App = ReturnType<typeof buildApp>;

const seed = async (db: DatabaseSync, withWants: boolean): Promise<void> => {
  db.exec("PRAGMA foreign_keys = ON;");
  createSchema(db);
  importCollection(db, {
    filename: "collection.csv",
    text: fixtureText,
    importedAt: "2026-10-20T20:00:00.000Z",
  });
  if (!withWants) return;
  // Ids far above the fixture's, so a want can never collide with an owned record unless a test says so.
  const client = createFakeDiscogsClient({
    wantlistPages: [
      [
        wantItem(9_100_001, "Wanted Artist", "Wanted One", "2026-11-01T10:00:00-08:00"),
        wantItem(9_100_002, "Wanted Artist", "Wanted Two", "2026-11-02T10:00:00-08:00"),
        // A record the collection holds too: one row, both flags (R3, R7).
        wantItem(FIXTURE_RECORDS[0]!.releaseId, FIXTURE_RECORDS[0]!.artist, FIXTURE_RECORDS[0]!.title, "2026-11-03T10:00:00-08:00"),
      ],
    ],
  });
  await syncWantlist(db, { client });
};

const readList = async (app: App, query: string): Promise<Record<string, unknown>> => {
  const response = await app.inject({ method: "GET", url: `/api/releases?${query}` });
  expect(response.statusCode).toBe(200);
  return response.json() as Record<string, unknown>;
};

describe("wantlist isolation", () => {
  let app: App;
  let db: DatabaseSync;
  let appWithWants: App;
  let dbWithWants: DatabaseSync;

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    await seed(db, false);
    app = buildApp(db, { config, telemetry: createMemoryTelemetry() });
    await app.ready();

    dbWithWants = new DatabaseSync(":memory:");
    await seed(dbWithWants, true);
    appWithWants = buildApp(dbWithWants, { config, telemetry: createMemoryTelemetry() });
    await appWithWants.ready();
  });

  afterEach(async () => {
    await app.close();
    await appWithWants.close();
    db.close();
    dbWithWants.close();
  });

  // The invariant the whole plan turns on: adding wants must not move a single collection number. Each case
  // compares the two databases rather than asserting a literal, so trimming the fixture never breaks it.
  it("does not change any collection number when wants exist", async () => {
    const bare = await readList(app, "limit=1&offset=0");
    const withWants = await readList(appWithWants, "limit=1&offset=0");

    expect(withWants["collectionTotal"]).toBe(bare["collectionTotal"]);
    expect(withWants["counts"]).toEqual(bare["counts"]);
    expect(withWants["decadeCounts"]).toEqual(bare["decadeCounts"]);
    expect(withWants["total"]).toBe(bare["total"]);
  });

  it("reports the wantlist beside the record total, never inside it", async () => {
    const page = await readList(appWithWants, "limit=1&offset=0");
    // Two pure wants. The third item is owned, so it is a record, not an extra want count beyond the two.
    expect(page["wantlistTotal"]).toBe(3);
    expect(page["collectionTotal"]).toBe(FIXTURE_RECORDS.length);
  });

  it("lists only wants under ?wantlist=1", async () => {
    const page = await readList(appWithWants, "limit=100&offset=0&wantlist=1");
    const items = page["items"] as { releaseId: number; wantlistAddedAt: string | null }[];
    expect(page["total"]).toBe(3);
    expect(items.every((item) => item.wantlistAddedAt !== null)).toBe(true);
    // The owned-and-wanted record is on the wantlist too, and appears once.
    expect(new Set(items.map((item) => item.releaseId)).size).toBe(items.length);
  });

  it("keeps the collection list free of pure wants", async () => {
    const page = await readList(appWithWants, "limit=200&offset=0");
    const items = page["items"] as { releaseId: number }[];
    expect(items.some((item) => item.releaseId === 9_100_001)).toBe(false);
  });

  it("facets the wantlist scope, and its collection totals stay collection-only", async () => {
    const summary = await readList(appWithWants, "facetSummary=1&wantlist=1");
    expect(summary["total"]).toBe(3);
    expect(summary["collectionTotal"]).toBe(FIXTURE_RECORDS.length);
    // Both wants carry Electronic / Deep House in the fake payload.
    expect(summary["genreCounts"]).toEqual({ Electronic: 3 });
  });

  it("never lets a pure want into a collection-scope selection", () => {
    // The selection bulk search and Auto Hunt use. With the scope absent it is the collection, so the unsearched
    // wants must not appear; with it set, they must.
    const collection = selectReleaseIds(dbWithWants, { status: "not_searched" });
    expect(collection.ids).not.toContain(9_100_001);
    expect(collection.total).toBe(collection.ids.length);

    const wants = selectReleaseIds(dbWithWants, { status: "not_searched", wantlist: true });
    expect(wants.ids).toContain(9_100_001);
    expect(wants.ids).toContain(9_100_002);
  });

  it("reports nothing in the collection lanes for a pure want", async () => {
    const lane = await readList(appWithWants, "limit=100&offset=0&lane=searched_no_match");
    expect(lane["total"]).toBe(0);
  });
});
