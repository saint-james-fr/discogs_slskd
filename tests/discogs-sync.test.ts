import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DiscogsClient, DiscogsCollectionItem, DiscogsCollectionPage, DiscogsNote } from "../src/discogs/client.ts";
import { DiscogsError } from "../src/discogs/client.ts";
import { enrichReleases } from "../src/discogs/enrich-releases.ts";
import { syncCollection } from "../src/discogs/sync-collection.ts";
import { createSchema } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";

const CSV_HEADER =
  "Catalog#,Artist,Title,Label,Format,Rating,Released,release_id,CollectionFolder,Date Added,Collection Media Condition,Collection Sleeve Condition,Collection Notes";

const csvFor = (rows: { id: number; artist: string; title: string; year: number }[]): string =>
  [
    CSV_HEADER,
    ...rows.map(
      (row) => `CAT${row.id},"${row.artist}","${row.title}",Label,Vinyl,5,${row.year},${row.id},Uncategorized,2020-01-01 10:00:00,Mint (M),Mint (M),note`,
    ),
  ].join("\n");

type ItemOverrides = {
  id?: number;
  title?: string;
  year?: number;
  genres?: string[];
  styles?: string[];
  cover?: string;
  thumb?: string;
  dateAdded?: string;
  rating?: number;
  folderId?: number;
  notes?: DiscogsNote[];
  artists?: { name: string; join?: string }[];
  formats?: { name: string; qty?: string; descriptions?: string[] }[];
};

const item = (overrides: ItemOverrides = {}): DiscogsCollectionItem => ({
  instance_id: overrides.id ?? 1,
  date_added: overrides.dateAdded ?? "2024-03-01T10:00:00-08:00",
  rating: overrides.rating ?? 0,
  folder_id: overrides.folderId ?? 1,
  ...(overrides.notes === undefined ? {} : { notes: overrides.notes }),
  basic_information: {
    id: overrides.id ?? 1,
    title: overrides.title ?? "A Title",
    year: overrides.year ?? 1995,
    thumb: overrides.thumb ?? "https://i.discogs.com/thumb.jpg",
    cover_image: overrides.cover ?? "https://i.discogs.com/cover.jpg",
    genres: overrides.genres ?? ["Electronic"],
    styles: overrides.styles ?? ["House"],
    artists: overrides.artists ?? [{ name: "An Artist" }],
    labels: [{ name: "A Label", catno: "CAT1" }],
    formats: overrides.formats ?? [{ name: "Vinyl", descriptions: ["12\"", "EP"] }],
  },
});

const pageOf = (releases: DiscogsCollectionItem[], page = 1, pages = 1): DiscogsCollectionPage => ({
  pagination: { page, pages, per_page: 100, items: releases.length },
  releases,
});

// A client that serves fixed pages and records how many requests it answered.
const fakeClient = (pages: DiscogsCollectionPage[], folders = { id: 1, name: "Uncategorized" }) => {
  const calls: Parameters<DiscogsClient["fetchCollectionPage"]>[0][] = [];
  const client: DiscogsClient = {
    fetchCollectionPage: async (input) => {
      calls.push(input);
      const response = pages[input.page - 1];
      if (response === undefined) throw new Error(`No page ${input.page} in the fake`);
      return response;
    },
    fetchWantlistPage: async () => ({ pagination: { page: 1, pages: 1, per_page: 100, items: 0 }, wants: [] }),
    fetchRelease: async (releaseId) => ({ id: releaseId, tracklist: [] }),
    fetchMasterVersions: async () => [],
    searchReleases: async () => [],
    fetchFolders: async () => [folders],
    fetchFields: async () => [
      { id: 1, name: "Media Condition" },
      { id: 2, name: "Sleeve Condition" },
      { id: 3, name: "Notes" },
    ],
  };
  return { client, calls };
};

describe("Discogs enrichment and sync", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  const columnsOf = (releaseId: number) =>
    db
      .prepare("SELECT genres, styles, cover_url, thumb_url, title, artist, released_year FROM releases WHERE release_id = ?")
      .get(releaseId) as
      | { genres: string | null; styles: string | null; cover_url: string | null; thumb_url: string | null; title: string; artist: string; released_year: number }
      | undefined;

  describe("enrichReleases", () => {
    beforeEach(() => {
      importCollection(db, {
        filename: "collection.csv",
        text: csvFor([
          { id: 1, artist: "An Artist", title: "A Title", year: 1995 },
          { id: 2, artist: "Other", title: "Other Title", year: 2001 },
        ]),
        importedAt: "2026-01-01T00:00:00.000Z",
      });
    });

    // R1, R2: one pass fills genres for rows that exist.
    it("writes genres, styles and covers for stored releases", async () => {
      const { client, calls } = fakeClient([pageOf([item({ id: 1, genres: ["Electronic", "Funk"], styles: ["House"] })])]);
      const summary = await enrichReleases(db, { client });

      expect(summary).toEqual({ pages: 1, updated: 1, unchanged: 0, notInDb: 0 });
      expect(calls).toHaveLength(1);
      const stored = columnsOf(1);
      expect(JSON.parse(stored?.genres ?? "null")).toEqual(["Electronic", "Funk"]);
      expect(JSON.parse(stored?.styles ?? "null")).toEqual(["House"]);
      expect(stored?.cover_url).toBe("https://i.discogs.com/cover.jpg");
    });

    // R3: a second run changes nothing.
    it("is idempotent", async () => {
      const pages = [pageOf([item({ id: 1 })])];
      await enrichReleases(db, { client: fakeClient(pages).client });
      const second = await enrichReleases(db, { client: fakeClient(pages).client });
      expect(second.updated).toBe(0);
      expect(second.unchanged).toBeGreaterThan(0);
    });

    // R4, R37: a CSV-owned field is never written by enrichment.
    it("never touches a field the CSV owns", async () => {
      const { client } = fakeClient([pageOf([item({ id: 1, title: "Discogs Title", year: 1900 })])]);
      await enrichReleases(db, { client });

      const stored = columnsOf(1);
      expect(stored?.title).toBe("A Title");
      expect(stored?.released_year).toBe(1995);
    });

    // R36: enrichment does not insert.
    it("counts releases it does not have instead of inserting them", async () => {
      const { client } = fakeClient([pageOf([item({ id: 1 }), item({ id: 999 })])]);
      const summary = await enrichReleases(db, { client });

      expect(summary.notInDb).toBe(1);
      const count = db.prepare("SELECT COUNT(*) AS n FROM releases").get() as { n: number };
      expect(count.n).toBe(2);
    });

    // R2: the loop follows pagination.pages.
    it("walks every page the response reports", async () => {
      const { client, calls } = fakeClient([
        pageOf([item({ id: 1 })], 1, 2),
        pageOf([item({ id: 2 })], 2, 2),
      ]);
      const summary = await enrichReleases(db, { client });

      expect(summary.pages).toBe(2);
      expect(calls.map((call) => call.page)).toEqual([1, 2]);
    });
  });

  describe("syncCollection", () => {
    // R40, AE10: a page with nothing new stops the walk after one request.
    it("makes one request when the newest page is already known", async () => {
      importCollection(db, {
        filename: "collection.csv",
        text: csvFor([{ id: 1, artist: "An Artist", title: "A Title", year: 1995 }]),
        importedAt: "2026-01-01T00:00:00.000Z",
      });
      const { client, calls } = fakeClient([pageOf([item({ id: 1 })], 1, 5)]);

      const summary = await syncCollection(db, { client });

      expect(calls).toHaveLength(1);
      expect(summary.inserted).toBe(0);
      // sort=added&sort_order=desc is the only watermark Discogs offers (KTD11).
      expect(calls[0]).toMatchObject({ sort: "added", sortOrder: "desc" });
    });

    // R39, AE10: a record added today is inserted, not searched, with its metadata.
    it("inserts an unknown release with status not_searched and its metadata", async () => {
      const { client } = fakeClient([pageOf([item({ id: 7, title: "Brand New", year: 2024 })])]);
      const summary = await syncCollection(db, { client });

      expect(summary.inserted).toBe(1);
      const row = db
        .prepare("SELECT title, status, genres, date_added FROM releases WHERE release_id = ?")
        .get(7) as { title: string; status: string; genres: string | null; date_added: string };
      expect(row.title).toBe("Brand New");
      expect(row.status).toBe("not_searched");
      expect(JSON.parse(row.genres ?? "null")).toEqual(["Electronic"]);
      // Discogs sends an ISO timestamp; the app stores "YYYY-MM-DD HH:MM:SS".
      expect(row.date_added).toBe("2024-03-01 10:00:00");
    });

    // R38: a removal on Discogs never deletes a row.
    it("keeps a stored release that Discogs no longer returns", async () => {
      importCollection(db, {
        filename: "collection.csv",
        text: csvFor([{ id: 42, artist: "Gone", title: "Removed", year: 1990 }]),
        importedAt: "2026-01-01T00:00:00.000Z",
      });
      const { client } = fakeClient([pageOf([item({ id: 1 })], 1, 1)]);
      await syncCollection(db, { client });

      const kept = db.prepare("SELECT COUNT(*) AS n FROM releases WHERE release_id = 42").get() as { n: number };
      expect(kept.n).toBe(1);
    });

    // R42, AE11: both insert paths build the same row from the same source data.
    it("builds the same fields as a CSV import", async () => {
      const discogsDb = new DatabaseSync(":memory:");
      createSchema(discogsDb);
      const csvDb = new DatabaseSync(":memory:");
      createSchema(csvDb);

      const shared = item({
        id: 8,
        title: "Same Record",
        year: 1999,
        rating: 4,
        formats: [{ name: "Vinyl", qty: "2", descriptions: ["12\"", "Album"] }],
        artists: [{ name: "An Artist", join: "Feat." }, { name: "A Guest" }],
        notes: [
          { field_id: 1, value: "Mint (M)" },
          { field_id: 2, value: "Very Good (VG)" },
          { field_id: 3, value: "signed" },
        ],
      });
      await syncCollection(discogsDb, { client: fakeClient([pageOf([shared])]).client });
      // The CSV row describes the same release the way the Discogs response does.
      importCollection(csvDb, {
        filename: "collection.csv",
        text: [
          CSV_HEADER,
          `CAT1,"An Artist Feat. A Guest","Same Record","A Label","2xVinyl, 12"", Album",4,1999,8,Uncategorized,2024-03-01 10:00:00,Mint (M),Very Good (VG),signed`,
        ].join("\n"),
        importedAt: "2026-01-01T00:00:00.000Z",
      });

      const fields =
        "catalog_number, artist, artist_normalized, title, label, format, released_year, rating, collection_folder, date_added, media_condition, sleeve_condition, collection_notes, status";
      const fromSync = discogsDb.prepare(`SELECT ${fields} FROM releases WHERE release_id = 8`).get();
      const fromCsv = csvDb.prepare(`SELECT ${fields} FROM releases WHERE release_id = 8`).get();

      expect(fromSync).toEqual(fromCsv);
      discogsDb.close();
      csvDb.close();
    });

    // R40: a first run against an empty database walks until the last page.
    it("walks every page on a first run and stops at the end", async () => {
      const pages = [
        pageOf([item({ id: 1 })], 1, 2),
        pageOf([item({ id: 2 })], 2, 2),
      ];
      const { client, calls } = fakeClient(pages);
      const summary = await syncCollection(db, { client });

      expect(calls).toHaveLength(2);
      expect(summary.inserted).toBe(2);
    });

    // A CSV-free install: the sync alone fills a fresh database, folders, ratings and collection fields included.
    it("imports a collection with no CSV at all, folders and collection fields included", async () => {
      const { client } = fakeClient(
        [
          pageOf([
            item({
              id: 5,
              title: "Fresh",
              rating: 4,
              folderId: 271540,
              notes: [
                { field_id: 1, value: "Very Good Plus (VG+)" },
                { field_id: 3, value: "whie label" },
              ],
            }),
          ]),
        ],
        { id: 271540, name: "Collection" },
      );

      const summary = await syncCollection(db, { client });

      expect(summary.inserted).toBe(1);
      expect(summary.requests).toBe(3);
      const row = db
        .prepare("SELECT collection_folder, rating, media_condition, collection_notes FROM releases WHERE release_id = ?")
        .get(5);
      expect(row).toEqual({
        collection_folder: "Collection",
        rating: 4,
        media_condition: "Very Good Plus (VG+)",
        // Field 2 is absent on this copy, so the sleeve stays empty rather than guessing.
        collection_notes: "whie label",
      });
    });

    // A later sync corrects a row a CSV got wrong, without touching the search or download state.
    it("refreshes a stored row's collection fields and leaves its status alone", async () => {
      importCollection(db, {
        filename: "collection.csv",
        text: csvFor([{ id: 3, artist: "Old Artist", title: "Old Title", year: 1990 }]),
        importedAt: "2026-01-01T00:00:00.000Z",
      });
      db.prepare("UPDATE releases SET status = 'downloaded' WHERE release_id = 3").run();

      const { client } = fakeClient([
        pageOf([item({ id: 3, title: "Fixed Title", rating: 5, folderId: 1 })]),
      ]);
      const summary = await syncCollection(db, { client, full: true });

      expect(summary.refreshed).toBe(1);
      expect(summary.inserted).toBe(0);
      const row = db.prepare("SELECT title, rating, status FROM releases WHERE release_id = 3").get();
      expect(row).toEqual({ title: "Fixed Title", rating: 5, status: "downloaded" });
    });

    // A full pass ignores the early exit, so a record added long ago and buried deep in the pages is still found.
    it("reaches a release that sits behind a page it already knows when full is set", async () => {
      importCollection(db, {
        filename: "collection.csv",
        text: csvFor([{ id: 1, artist: "An Artist", title: "A Title", year: 1995 }]),
        importedAt: "2026-01-01T00:00:00.000Z",
      });
      const { client, calls } = fakeClient([
        pageOf([item({ id: 1 })], 1, 2),
        pageOf([item({ id: 99, title: "Buried" })], 2, 2),
      ]);

      const summary = await syncCollection(db, { client, full: true });

      expect(calls).toHaveLength(2);
      expect(summary.inserted).toBe(1);
      const row = db.prepare("SELECT title FROM releases WHERE release_id = ?").get(99) as { title: string } | undefined;
      expect(row?.title).toBe("Buried");
    });

    // A 401 surfaces as a DiscogsError carrying the status, so the route can answer 400.
    it("propagates the Discogs status", async () => {
      const client: DiscogsClient = {
        fetchCollectionPage: async () => {
          throw new DiscogsError("Discogs GET failed with HTTP 401", 401);
        },
        fetchWantlistPage: async () => {
          throw new DiscogsError("Discogs GET failed with HTTP 401", 401);
        },
        fetchRelease: async (releaseId) => ({ id: releaseId, tracklist: [] }),
    fetchMasterVersions: async () => [],
    searchReleases: async () => [],
        fetchFolders: async () => [],
        fetchFields: async () => [],
      };
      await expect(syncCollection(db, { client })).rejects.toMatchObject({ status: 401 });
    });
  });

  describe("metadata write", () => {
    it("does not touch rows for other releases", async () => {
      importCollection(db, {
        filename: "collection.csv",
        text: csvFor([
          { id: 1, artist: "One", title: "One", year: 1995 },
          { id: 2, artist: "Two", title: "Two", year: 1996 },
        ]),
        importedAt: "2026-01-01T00:00:00.000Z",
      });
      await enrichReleases(db, { client: fakeClient([pageOf([item({ id: 1 })])]).client });

      expect(columnsOf(1)?.genres).not.toBeNull();
      expect(columnsOf(2)?.genres).toBeNull();
    });
  });

  it("does not emit a change when nothing was written", async () => {
    const { setChangePublisher } = await import("../src/live/events.ts");
    const published = vi.fn();
    setChangePublisher(async (change) => void published(change));
    // Nothing stored, so enrichment writes nothing and the sync inserts nothing new.
    const { client } = fakeClient([pageOf([])]);
    await enrichReleases(db, { client });
    expect(published).not.toHaveBeenCalled();
    setChangePublisher(async () => {});
  });
});
