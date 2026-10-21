import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import type { ListReleasesResult } from "../src/releases/list-releases.ts";

const FIXTURE_PATH = new URL("../parisgoodrecords-collection-20261020-2011.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");

const config: AppConfig = {
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 30_000,
  slskd: null,
  downloadsDir: "",
  libraryDir: "",
};

type App = ReturnType<typeof buildApp>;

describe("releases API", () => {
  let db: DatabaseSync;
  let app: App;

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, {
      filename: "collection.csv",
      text: fixtureText,
      importedAt: "2026-10-20T20:00:00.000Z",
    });
    app = buildApp(db, { config });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  it("returns the first page with 100 items and counts for the whole collection", async () => {
    const response = await app.inject({ method: "GET", url: "/api/releases" });
    expect(response.statusCode).toBe(200);
    const body = response.json<ListReleasesResult>();
    expect(body.items).toHaveLength(100);
    expect(body.total).toBe(2029);
    expect(body.collectionTotal).toBe(2029);
    expect(body.counts.not_searched).toBe(2029);
    expect(body.counts.downloaded).toBe(0);
  });

  it("pages with limit and offset without overlap", async () => {
    const first = (await app.inject({ method: "GET", url: "/api/releases?limit=50&offset=0" })).json<ListReleasesResult>();
    const second = (await app.inject({ method: "GET", url: "/api/releases?limit=50&offset=50" })).json<ListReleasesResult>();
    const firstIds = new Set(first.items.map((item) => item.releaseId));
    expect(second.items.some((item) => firstIds.has(item.releaseId))).toBe(false);
  });

  it("filters by status and reports the filtered total", async () => {
    db.prepare("UPDATE releases SET status = 'failed' WHERE release_id IN (1690915, 5617147)").run();
    const response = await app.inject({ method: "GET", url: "/api/releases?status=failed" });
    const body = response.json<ListReleasesResult>();
    expect(body.total).toBe(2);
    expect(body.items.every((item) => item.status === "failed")).toBe(true);
    // Counts ignore the filter.
    expect(body.counts.failed).toBe(2);
    expect(body.counts.not_searched).toBe(2027);
  });

  it("searches artist, title, label and catalog number case-insensitively", async () => {
    const byArtist = (await app.inject({ method: "GET", url: "/api/releases?q=DOMU" })).json<ListReleasesResult>();
    const byCatalog = (await app.inject({ method: "GET", url: "/api/releases?q=EES008" })).json<ListReleasesResult>();
    expect(byCatalog.items.map((item) => item.releaseId)).toContain(5617147);
    expect(byArtist.total).toBeGreaterThan(0);
    expect(
      byArtist.items.every((item) =>
        [item.artist, item.title, item.label ?? "", item.catalogNumber]
          .some((field) => field.toLowerCase().includes("domu")),
      ),
    ).toBe(true);
    // "%" must match literally. Unescaped, it would match every row (2,029).
    const percent = (await app.inject({ method: "GET", url: "/api/releases?q=%25" })).json<ListReleasesResult>();
    expect(percent.total).toBeLessThan(2029);
    expect(
      percent.items.every((item) =>
        [item.artist, item.title, item.label ?? "", item.catalogNumber]
          .some((field) => field.includes("%")),
      ),
    ).toBe(true);
  });

  it("rejects an unknown status filter", async () => {
    const response = await app.inject({ method: "GET", url: "/api/releases?status=nope" });
    expect(response.statusCode).toBe(400);
  });

  it("rejects out-of-range paging", async () => {
    const tooBig = await app.inject({ method: "GET", url: "/api/releases?limit=501" });
    const negative = await app.inject({ method: "GET", url: "/api/releases?offset=-1" });
    expect(tooBig.statusCode).toBe(400);
    expect(negative.statusCode).toBe(400);
  });

  it("returns the configured batch size and the default page size", async () => {
    const response = await app.inject({ method: "GET", url: "/api/config" });
    expect(response.json()).toEqual({ batchSize: 25, searchConcurrency: 2, pageSize: 100 });
  });

  it("filters by the first letter of the artist, and # for artists that do not start with a letter", async () => {
    const expected = (
      db
        .prepare("SELECT COUNT(*) AS n FROM releases WHERE UPPER(SUBSTR(artist_normalized, 1, 1)) = 'D'")
        .get() as { n: number }
    ).n;
    const byD = (await app.inject({ method: "GET", url: "/api/releases?letter=d&limit=500" })).json<ListReleasesResult>();
    expect(byD.total).toBe(expected);
    expect(expected).toBeGreaterThan(0);
    expect(byD.items.every((item) => item.artistNormalized.toUpperCase().startsWith("D"))).toBe(true);

    const other = (await app.inject({ method: "GET", url: "/api/releases?letter=%23&limit=500" })).json<ListReleasesResult>();
    expect(other.items.every((item) => !/^[A-Za-z]/.test(item.artistNormalized))).toBe(true);

    const invalid = await app.inject({ method: "GET", url: "/api/releases?letter=AB" });
    expect(invalid.statusCode).toBe(400);
  });

  it("filters by one decade and matches the database year range", async () => {
    const expected = (
      db
        .prepare("SELECT COUNT(*) AS n FROM releases WHERE released_year >= 1980 AND released_year < 1990")
        .get() as { n: number }
    ).n;
    const response = await app.inject({ method: "GET", url: "/api/releases?decades=1980&limit=500" });
    const body = response.json<ListReleasesResult>();
    expect(body.total).toBe(expected);
    expect(body.items.every((item) => item.releasedYear !== null && item.releasedYear >= 1980 && item.releasedYear < 1990)).toBe(true);
  });

  it("combines several decades with OR", async () => {
    const one = (await app.inject({ method: "GET", url: "/api/releases?decades=1980" })).json<ListReleasesResult>();
    const two = (await app.inject({ method: "GET", url: "/api/releases?decades=1990" })).json<ListReleasesResult>();
    const both = (await app.inject({ method: "GET", url: "/api/releases?decades=1980,1990" })).json<ListReleasesResult>();
    expect(both.total).toBe(one.total + two.total);
  });

  it("filters releases without a year with decades=unknown", async () => {
    const nulls = (
      db.prepare("SELECT COUNT(*) AS n FROM releases WHERE released_year IS NULL").get() as { n: number }
    ).n;
    const body = (await app.inject({ method: "GET", url: "/api/releases?decades=unknown&limit=500" })).json<ListReleasesResult>();
    expect(body.total).toBe(nulls);
    expect(body.items.every((item) => item.releasedYear === null)).toBe(true);
  });

  it("returns decade counts that ignore the decade filter but respect status", async () => {
    db.prepare("UPDATE releases SET status = 'failed' WHERE release_id IN (1690915)").run();
    const body = (await app.inject({ method: "GET", url: "/api/releases?decades=1990&status=failed" })).json<ListReleasesResult>();
    // The decade filter (1990) narrows the list to nothing, but the 1980 bucket still counts the failed 1984 release.
    expect(body.total).toBe(0);
    expect(body.decadeCounts["1980"]).toBe(1);
    expect(Object.values(body.decadeCounts).reduce((sum, n) => sum + n, 0)).toBe(1);
  });

  it("rejects an invalid decade", async () => {
    const response = await app.inject({ method: "GET", url: "/api/releases?decades=1985" });
    expect(response.statusCode).toBe(400);
  });

  it("keeps the DB as the source of truth across app restarts", async () => {
    db.prepare("UPDATE releases SET status = 'searching' WHERE release_id = 1690915").run();
    await app.close();
    app = buildApp(db, { config });
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/api/releases?status=searching" });
    expect(response.json<ListReleasesResult>().items.map((item) => item.releaseId)).toEqual([1690915]);
  });
});
