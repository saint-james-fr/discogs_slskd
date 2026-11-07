import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import {
  CollectionCsvError,
  parseCollectionCsv,
} from "../src/import/parse-collection-csv.ts";
import { importCollection } from "../src/import/upsert-releases.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");

const HEADER_LINE = fixtureText.split(/\r?\n/)[0] ?? "";
const FIRST_DATA_LINE = fixtureText.split(/\r?\n/)[1] ?? "";

// Counted from the fixture rather than hardcoded, so trimming it never needs a numeric edit here.
const FIXTURE = parseCollectionCsv(fixtureText);
const ROWS = FIXTURE.totalRows;
const RELEASES = FIXTURE.records.length;
const DUPLICATES = FIXTURE.duplicateRows;

const freshDb = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  createSchema(db);
  return db;
};

const countReleases = (db: DatabaseSync): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM releases").get() as { n: number }).n;

const countImports = (db: DatabaseSync): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM imports").get() as { n: number }).n;

const importAt = (db: DatabaseSync, text: string, filename = "collection.csv") =>
  importCollection(db, { filename, text, importedAt: "2026-10-20T20:00:00.000Z" });

describe("parseCollectionCsv", () => {
  it("parses the export: every row is read and duplicate release_ids collapse", () => {
    expect(FIXTURE.totalRows).toBe(ROWS);
    expect(FIXTURE.records).toHaveLength(RELEASES);
    expect(FIXTURE.duplicateRows).toBe(DUPLICATES);
    expect(DUPLICATES).toBeGreaterThan(0);
  });

  it("keeps the later row for a duplicate release_id", () => {
    // 533600 appears twice: sleeve "Very Good (VG)" first, "Very Good Plus (VG+)" later.
    const parsed = parseCollectionCsv(fixtureText);
    const record = parsed.records.find((r) => r.releaseId === 533600);
    expect(record?.sleeveCondition).toBe("Very Good Plus (VG+)");
  });

  it("maps Discogs year 0 (unknown) to null", () => {
    const row = `${HEADER_LINE}\nRUM 5,Garage (2),Saved,Label,"12""",,0,1,Uncategorized,2017-06-06 21:23:40,,,\n`;
    const parsed = parseCollectionCsv(row);
    expect(parsed.records[0]?.releasedYear).toBeNull();
  });

  it("rejects a file missing expected headers", () => {
    expect(() => parseCollectionCsv("Catalog#,Artist\nX,Y\n")).toThrow(CollectionCsvError);
  });

  it("rejects a row with a non-numeric release_id", () => {
    const bad = `${HEADER_LINE}\nRUM 5,Garage (2),Saved,Label,"12""",,1984,abc,Uncategorized,2017-06-06 21:23:40,,,\n`;
    expect(() => parseCollectionCsv(bad)).toThrow(/invalid release_id/);
  });
});

describe("importCollection", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = freshDb();
  });

  it("first import inserts one release per unique release_id", () => {
    const summary = importAt(db, fixtureText);
    expect(summary.recordsTotal).toBe(ROWS);
    expect(summary.duplicateRows).toBe(DUPLICATES);
    expect(summary.recordsNew).toBe(RELEASES);
    expect(summary.recordsUpdated).toBe(0);
    expect(countReleases(db)).toBe(RELEASES);
  });

  it("re-importing the same file is idempotent: no new and no updated records", () => {
    importAt(db, fixtureText);
    const second = importAt(db, fixtureText, "collection-again.csv");
    expect(second.recordsNew).toBe(0);
    expect(second.recordsUpdated).toBe(0);
    expect(countReleases(db)).toBe(RELEASES);
    expect(countImports(db)).toBe(2);
  });

  it("updates Discogs metadata on re-import but never changes status", () => {
    importAt(db, fixtureText);
    db.prepare("UPDATE releases SET status = 'searching' WHERE release_id = ?").run(1690915);

    const changed = fixtureText.replace("voici une note de collection", "note modifiee");
    const summary = importAt(db, changed);

    expect(summary.recordsUpdated).toBe(1);
    expect(summary.recordsNew).toBe(0);

    const row = db
      .prepare("SELECT status, collection_notes FROM releases WHERE release_id = ?")
      .get(1690915) as { status: string; collection_notes: string };
    expect(row.status).toBe("searching");
    expect(row.collection_notes).toBe("note modifiee");
  });

  it("keeps a release that is missing from a newer CSV", () => {
    importAt(db, fixtureText);
    // Newer export with only the header and one row.
    const subset = `${HEADER_LINE}\r\n${FIRST_DATA_LINE}\r\n`;
    const summary = importAt(db, subset);

    expect(summary.recordsNew).toBe(0);
    expect(countReleases(db)).toBe(RELEASES);
  });

  it("adds releases that are new in a later CSV with status not_searched", () => {
    const first = `${HEADER_LINE}\r\n${FIRST_DATA_LINE}\r\n`;
    importAt(db, first);
    expect(countReleases(db)).toBe(1);

    // Second data row of the export: EES008 / release 5617147.
    const summary = importAt(db, fixtureText);
    expect(summary.recordsNew).toBe(RELEASES - 1);
    const added = db
      .prepare("SELECT status FROM releases WHERE release_id = 5617147")
      .get() as { status: string } | undefined;
    expect(added?.status).toBe("not_searched");
  });

  it("stores artist_normalized without the Discogs (n) suffix", () => {
    importAt(db, fixtureText);
    const row = db
      .prepare("SELECT artist, artist_normalized FROM releases WHERE release_id = 5493363")
      .get() as { artist: string; artist_normalized: string };
    expect(row.artist).toBe("Mirage (23)");
    expect(row.artist_normalized).toBe("Mirage");
  });

  it("records the import in the imports table with the file hash", () => {
    importAt(db, fixtureText, "collection.csv");
    const row = db
      .prepare("SELECT filename, file_sha256, records_total, duplicate_rows FROM imports")
      .get() as { filename: string; file_sha256: string; records_total: number; duplicate_rows: number };
    expect(row.filename).toBe("collection.csv");
    expect(row.file_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(row.records_total).toBe(ROWS);
    expect(row.duplicate_rows).toBe(DUPLICATES);
  });

  it("rejects an invalid file without writing anything", () => {
    expect(() => importAt(db, "not,a,collection\n1,2,3\n")).toThrow(CollectionCsvError);
    expect(countReleases(db)).toBe(0);
    expect(countImports(db)).toBe(0);
  });
});
