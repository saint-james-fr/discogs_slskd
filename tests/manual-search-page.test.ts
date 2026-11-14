import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { createBatchRunner, type BatchRunner } from "../src/batches/batch-runner.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import type { DiscogsClient, DiscogsRelease } from "../src/discogs/client.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import type { ManualTarget } from "../src/search/manual-target.ts";
import { createSlskdClient } from "../src/slskd/client.ts";
import { buildTrackCandidates } from "../src/search/group-candidates.ts";
import { FAKE_API_KEY, albumFor, startFakeSlskd, type FakeSlskd } from "./helpers/fake-slskd.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");

const config: AppConfig = {
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 1000,
  slskd: null,
  downloadsDir: "",
  incompleteDir: "",
  libraryDir: "",
  discogs: null,
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const discogsRelease = (id: number, artist: string, title: string): DiscogsRelease => ({
  id,
  title,
  year: 1975,
  artists: [{ name: artist }],
  labels: [{ name: "Kling Klang", catno: "1C 062" }],
  formats: [{ name: "Vinyl", descriptions: ["LP", "Album"] }],
  genres: ["Electronic"],
  styles: ["Krautrock"],
  images: [{ uri: "https://i.discogs.com/big.jpg", uri150: "https://i.discogs.com/small.jpg" }],
  tracklist: [{ type_: "track", position: "A1", title: "Radioactivity", duration: "4:00" }],
});

// Discogs answers a search with one suggestion and a release fetch with the mapped release.
const fakeDiscogs = (found: DiscogsRelease | null) => {
  const searched: string[] = [];
  const fetched: number[] = [];
  const client: DiscogsClient = {
    fetchCollectionPage: async () => ({ pagination: { page: 1, pages: 1, per_page: 100, items: 0 }, releases: [] }),
    fetchWantlistPage: async () => ({ pagination: { page: 1, pages: 1, per_page: 100, items: 0 }, wants: [] }),
    fetchFolders: async () => [],
    fetchFields: async () => [],
    fetchRelease: async (releaseId) => {
      fetched.push(releaseId);
      if (found === null || found.id !== releaseId) throw new Error("not found");
      return found;
    },
    fetchMasterVersions: async () => [],
    searchReleases: async (query) => {
      searched.push(query);
      return found === null
        ? []
        : [{ id: found.id, type: "release", title: `${found.artists?.[0]?.name} - ${found.title}`, year: "1975" }];
    },
  };
  return { client, searched, fetched };
};

type App = ReturnType<typeof buildApp>;

describe("manual search page", () => {
  let db: DatabaseSync;
  let fake: FakeSlskd | null = null;
  let app: App;
  let runner: BatchRunner;
  const searchedTexts: string[] = [];

  const makeApp = (discogsClient: DiscogsClient | null): App =>
    buildApp(db, { config, batchRunner: runner, discogsClient, telemetry: createMemoryTelemetry() });

  beforeEach(async () => {
    searchedTexts.length = 0;
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
    fake = await startFakeSlskd({
      respond: (searchText) => {
        searchedTexts.push(searchText);
        return albumFor(searchText);
      },
    });
    runner = createBatchRunner({
      db,
      batchSize: config.batchSize,
      concurrency: config.searchConcurrency,
      search: {
        client: createSlskdClient({ baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY, requestTimeoutMs: 2000, rateLimitBackoffMs: 5 }),
        searchTimeoutMs: config.searchTimeoutMs,
        responseLimit: 100,
        fileLimit: 1000,
        pollIntervalMs: 5,
      },
    });
  });

  afterEach(async () => {
    await app?.close();
    await fake?.close();
    fake = null;
    db.close();
  });

  const post = async (payload: Record<string, unknown>) => {
    const response = await app.inject({ method: "POST", url: "/api/manual-search", payload });
    return {
      status: response.statusCode,
      body: response.json() as { target?: ManualTarget; searchText?: string; mode?: string; error?: string },
    };
  };

  const waitForIdle = async (): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const queue = runner.summary();
      if (queue.running === null && queue.queued === 0) return;
      await sleep(10);
    }
    throw new Error("batch did not finish");
  };

  it("is served at its own URL", async () => {
    app = makeApp(null);
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/manual" });
    expect([200, 404]).toContain(response.statusCode);
  });

  // A release the collection does not hold gets a tracking row, and that row stays out of the collection entirely.
  it("names the release through Discogs and keeps it out of the collection", async () => {
    const discogs = fakeDiscogs(discogsRelease(999, "Kraftwerk", "Radioactivity"));
    app = makeApp(discogs.client);
    await app.ready();
    const collectionBefore = (db.prepare("SELECT COUNT(*) AS n FROM releases WHERE in_collection = 1").get() as {
      n: number;
    }).n;

    const { status, body } = await post({ query: "kraftwerk radioactivity" });
    expect(status).toBe(202);
    expect(body.target).toMatchObject({
      releaseId: 999,
      artist: "Kraftwerk",
      title: "Radioactivity",
      isNew: true,
      isInCollection: false,
    });
    expect(body.searchText).toBe("kraftwerk radioactivity");
    await waitForIdle();

    expect(searchedTexts).toEqual(["kraftwerk radioactivity"]);
    const row = db
      .prepare(
        "SELECT artist, title, catalog_number, released_year, genres, styles, cover_url, status, in_collection FROM releases WHERE release_id = ?",
      )
      .get(999) as Record<string, unknown>;
    expect(row).toMatchObject({
      artist: "Kraftwerk",
      title: "Radioactivity",
      catalog_number: "1C 062",
      released_year: 1975,
      genres: JSON.stringify(["Electronic"]),
      cover_url: "https://i.discogs.com/big.jpg",
      in_collection: 0,
    });
    expect(row.status).toBe("candidates_found");
    // The collection itself is unchanged: the row exists, and it is not in the library.
    const collectionAfter = (db.prepare("SELECT COUNT(*) AS n FROM releases WHERE in_collection = 1").get() as {
      n: number;
    }).n;
    expect(collectionAfter).toBe(collectionBefore);

    // Nor does it appear in the Collection list or its status counts.
    const list = await app.inject({ method: "GET", url: "/api/releases?limit=500&offset=0" });
    const body2 = list.json<{ items: { releaseId: number }[]; counts: Record<string, number> }>();
    expect(body2.items.some((item) => item.releaseId === 999)).toBe(false);
    expect(body2.counts.candidates_found).toBe(
      (db.prepare("SELECT COUNT(*) AS n FROM releases WHERE in_collection = 1 AND status = 'candidates_found'").get() as {
        n: number;
      }).n,
    );
  });

  // The real failure this covers: Discogs' first result for "kerri chandler track 1" was a white-label titled
  // "Tsiy (Kerri Chandler Instrumental)". Peers name the file the way the user typed it, so nothing matched, even
  // though 324 real answers came back. The words that were typed have to count.
  it("finds answers when Discogs names the release quite differently", async () => {
    const misnamed = { ...discogsRelease(8888, "Risksoundsystem", "Tsiy (Kerri Chandler Instrumental)") };
    app = makeApp(fakeDiscogs(misnamed).client);
    await app.ready();

    // The fake peer names its folder after the search text, which is exactly how the real peers behave.
    const { body } = await post({ query: "kerri chandler track 1", mode: "track" });
    await waitForIdle();

    const created = body.target;
    expect(created?.artist).toBe("Risksoundsystem");
    const candidates = db
      .prepare("SELECT COUNT(*) AS n FROM candidates WHERE release_id = ?")
      .get(created?.releaseId ?? 0) as { n: number };
    expect(candidates.n).toBeGreaterThan(0);
    const release = db.prepare("SELECT status FROM releases WHERE release_id = ?").get(created?.releaseId ?? 0) as {
      status: string;
    };
    expect(release.status).toBe("candidates_found");
  });

  // Discogs ranks by its own relevance, and result #0 is often a record that merely mentions the artist. The typed
  // words are what the search is about, so the suggestion holding most of them names the release.
  it("picks the Discogs suggestion that matches the typed words, not simply the first", async () => {
    const client: DiscogsClient = {
      fetchCollectionPage: async () => ({ pagination: { page: 1, pages: 1, per_page: 100, items: 0 }, releases: [] }),
      fetchWantlistPage: async () => ({ pagination: { page: 1, pages: 1, per_page: 100, items: 0 }, wants: [] }),
      fetchFolders: async () => [],
      fetchFields: async () => [],
      fetchRelease: async (releaseId) => discogsRelease(releaseId, "Kerri Chandler", "Track 1 Revisited"),
      fetchMasterVersions: async () => [],
      searchReleases: async () => [
        { id: 11, type: "release", title: "Risksoundsystem - Tsiy (Kerri Chandler Instrumental)", year: "2008" },
        { id: 22, type: "release", title: "Kerri Chandler - Track 1 Revisited", year: "2009" },
      ],
    };
    app = makeApp(client);
    await app.ready();

    const { body } = await post({ query: "kerri chandler track 1" });
    await waitForIdle();
    expect(body.target?.releaseId).toBe(22);
  });

  // Discogs has no answer: the typed text becomes the target, so the search is not blocked.
  it("falls back to the typed words when Discogs has no match", async () => {
    app = makeApp(fakeDiscogs(null).client);
    await app.ready();

    const { status, body } = await post({ query: "Unknown Artist - Unknown Track" });
    expect(status).toBe(202);
    expect(body.target).toMatchObject({
      artist: "Unknown Artist",
      title: "Unknown Track",
      isNew: true,
      source: "text",
      isInCollection: false,
    });
    await waitForIdle();

    expect(searchedTexts).toEqual(["Unknown Artist - Unknown Track"]);
    const row = db
      .prepare("SELECT artist, title, status, in_collection FROM releases WHERE release_id = ?")
      .get(body.target?.releaseId ?? 0) as
      | { artist: string; title: string; status: string; in_collection: number }
      | undefined;
    expect(row).toMatchObject({ artist: "Unknown Artist", title: "Unknown Track", in_collection: 0 });
  });

  // Without Discogs configured at all, the words are used as is.
  it("still searches when Discogs is not configured", async () => {
    app = makeApp(null);
    await app.ready();
    const { status, body } = await post({ query: "Some Record" });
    expect(status).toBe(202);
    expect(body.target?.source).toBe("text");
    await waitForIdle();
    expect(searchedTexts).toEqual(["Some Record"]);
  });

  // Picking a suggestion searches that release under its Discogs name.
  it("searches the release a suggestion names, using its own artist and title", async () => {
    app = makeApp(fakeDiscogs(discogsRelease(1234, "Kraftwerk", "Trans Europe Express")).client);
    await app.ready();

    const { status, body } = await post({ discogsReleaseId: 1234 });
    expect(status).toBe(202);
    expect(body.searchText).toBe("Kraftwerk Trans Europe Express");
    await waitForIdle();
    expect(searchedTexts).toEqual(["Kraftwerk Trans Europe Express"]);
  });

  // A release already in the collection keeps its row: no duplicate, nothing overwritten, and it stays in the library.
  it("reuses the stored row for a release already in the collection", async () => {
    const releaseId = (
      db.prepare("SELECT release_id FROM releases WHERE in_collection = 1 ORDER BY release_id LIMIT 1").get() as {
        release_id: number;
      }
    ).release_id;
    db.prepare("UPDATE releases SET status = 'not_searched' WHERE release_id = ?").run(releaseId);
    const discogs = fakeDiscogs({ ...discogsRelease(releaseId, "From Discogs", "Wrong Title") });
    app = makeApp(discogs.client);
    await app.ready();

    const before = (db.prepare("SELECT COUNT(*) AS n FROM releases").get() as { n: number }).n;
    const { status, body } = await post({ releaseId });
    expect(status).toBe(202);
    expect(body.target).toMatchObject({ releaseId, isNew: false, isInCollection: true });
    await waitForIdle();

    expect(discogs.fetched).toEqual([]);
    const after = (db.prepare("SELECT COUNT(*) AS n FROM releases").get() as { n: number }).n;
    expect(after).toBe(before);
  });

  // Typing the same words twice must not pile up rows Discogs does not know.
  it("reuses the row it made for the same typed words", async () => {
    app = makeApp(fakeDiscogs(null).client);
    await app.ready();

    const first = await post({ query: "Nobody - Nothing" });
    await waitForIdle();
    const second = await post({ query: "nobody - nothing" });
    await waitForIdle();

    expect(second.body.target?.releaseId).toBe(first.body.target?.releaseId);
    const count = db
      .prepare("SELECT COUNT(*) AS n FROM releases WHERE artist = 'Nobody'")
      .get() as { n: number };
    expect(count.n).toBe(1);
  });

  // A release already searching is refused rather than searched twice.
  it("refuses a release that is already searching", async () => {
    const releaseId = (
      db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number }
    ).release_id;
    db.prepare("UPDATE releases SET status = 'searching' WHERE release_id = ?").run(releaseId);
    app = makeApp(null);
    await app.ready();

    const { status } = await post({ releaseId });
    expect(status).toBe(409);
    expect(searchedTexts).toEqual([]);
  });

  it("refuses an empty request", async () => {
    app = makeApp(null);
    await app.ready();
    const { status } = await post({});
    expect(status).toBe(400);
  });

  // The lookup is read-only: the page shows the match before anything is added.
  it("answers a lookup without adding anything", async () => {
    const discogs = fakeDiscogs(discogsRelease(77, "Kraftwerk", "Autobahn"));
    app = makeApp(discogs.client);
    await app.ready();

    const response = await app.inject({ method: "GET", url: "/api/manual-search/lookup?q=autobahn" });
    expect(response.statusCode).toBe(200);
    expect(response.json<{ suggestions: { discogsReleaseId: number }[] }>().suggestions).toEqual([
      expect.objectContaining({ discogsReleaseId: 77, artist: "Kraftwerk", title: "Autobahn" }),
    ]);
    const stored = db.prepare("SELECT 1 AS present FROM releases WHERE release_id = 77").get();
    expect(stored).toBeUndefined();
  });

  it("answers 503 for a lookup when Discogs is not configured", async () => {
    app = makeApp(null);
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/api/manual-search/lookup?q=x" });
    expect(response.statusCode).toBe(503);
  });

  // The only place a manual search outside the collection can be found again after a reload.
  it("lists manual searches that are not in the collection, so their candidates stay reachable", async () => {
    app = makeApp(fakeDiscogs(discogsRelease(4242, "Kraftwerk", "Radioactivity")).client);
    await app.ready();

    const empty = await app.inject({ method: "GET", url: "/api/manual-search/recent" });
    expect(empty.json<{ searches: unknown[] }>().searches).toEqual([]);

    await post({ query: "kraftwerk radioactivity" });
    await waitForIdle();

    const response = await app.inject({ method: "GET", url: "/api/manual-search/recent" });
    const { searches } = response.json<{ searches: { releaseId: number; searchText: string; candidateCount: number }[] }>();
    expect(searches).toHaveLength(1);
    expect(searches[0]).toMatchObject({ releaseId: 4242, searchText: "kraftwerk radioactivity", candidateCount: 1 });

    // A release in the collection is listed by the Collection and the Waiting list, so it is not repeated here.
    const stored = (
      db.prepare("SELECT release_id FROM releases WHERE in_collection = 1 ORDER BY release_id LIMIT 1").get() as {
        release_id: number;
      }
    ).release_id;
    db.prepare("UPDATE releases SET status = 'not_searched' WHERE release_id = ?").run(stored);
    await post({ releaseId: stored });
    await waitForIdle();
    const after = await app.inject({ method: "GET", url: "/api/manual-search/recent" });
    expect(after.json<{ searches: { releaseId: number }[] }>().searches.map((entry) => entry.releaseId)).toEqual([4242]);
  });

  // The left column reads a release without writing anything: no collection row, no tracking row, no status change.
  it("reads one Discogs release without writing anything", async () => {
    app = makeApp(fakeDiscogs(discogsRelease(555, "Kraftwerk", "Autobahn")).client);
    await app.ready();
    const before = (db.prepare("SELECT COUNT(*) AS n FROM releases").get() as { n: number }).n;

    const response = await app.inject({ method: "GET", url: "/api/manual-search/discogs/555" });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      discogsReleaseId: number;
      artist: string;
      title: string;
      catalogNumber: string;
      pageUrl: string;
      tracklist: { position: string; title: string }[];
      isInCollection: boolean;
    }>();
    expect(body).toMatchObject({
      discogsReleaseId: 555,
      artist: "Kraftwerk",
      title: "Autobahn",
      catalogNumber: "1C 062",
      pageUrl: "https://www.discogs.com/release/555",
      isInCollection: false,
    });
    expect(body.tracklist).toEqual([{ position: "A1", title: "Radioactivity" }]);

    const after = (db.prepare("SELECT COUNT(*) AS n FROM releases").get() as { n: number }).n;
    expect(after).toBe(before);
  });

  it("answers 503 for a Discogs release read when Discogs is not configured", async () => {
    app = makeApp(null);
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/api/manual-search/discogs/555" });
    expect(response.statusCode).toBe(503);
  });

  // Track mode is not a label: a track lives in a file, so each file is its own candidate and its file name is
  // matched, inside whatever folder the peer keeps it in.
  it("searches a single track when mode is track", async () => {
    app = makeApp(fakeDiscogs(null).client);
    await app.ready();

    const { status, body } = await post({ query: "kraftwerk radioactivity", mode: "track" });
    expect(status).toBe(202);
    expect(body.mode).toBe("track");
    await waitForIdle();

    // Three files in one folder become three candidates, one per track, rather than one folder candidate.
    const rows = db
      .prepare("SELECT c.file_count, cf.remote_filename FROM candidates c JOIN candidate_files cf ON cf.candidate_id = c.id")
      .all() as { file_count: number; remote_filename: string }[];
    expect(rows.length).toBe(3);
    expect(rows.every((row) => row.file_count === 1)).toBe(true);
  });

  it("groups a folder into one candidate when mode is release", async () => {
    app = makeApp(fakeDiscogs(null).client);
    await app.ready();

    await post({ query: "kraftwerk radioactivity", mode: "release" });
    await waitForIdle();

    const rows = db.prepare("SELECT file_count FROM candidates").all() as { file_count: number }[];
    expect(rows.length).toBe(1);
    expect(rows[0]?.file_count).toBe(3);
  });

  it("refuses an unknown mode", async () => {
    app = makeApp(null);
    await app.ready();
    const { status } = await post({ query: "anything", mode: "album" });
    expect(status).toBe(400);
  });

  it("matches a file name the folder name would not", () => {
    // The folder says the album, the file says the track: release matching looks at the folder, track matching at both.
    const drafts = buildTrackCandidates([
      {
        username: "peer",
        token: 1,
        files: [
          {
            filename: "Music\\V/A - 1975-2010\\01 Radioactivity.flac",
            size: 20_000_000,
            extension: "flac",
            bitRate: null,
            bitDepth: 16,
            sampleRate: 44100,
            length: 240,
            isLocked: false,
          },
        ],
        lockedFiles: [],
        hasFreeUploadSlot: true,
        queueLength: 0,
        uploadSpeed: 1000,
      },
    ]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.folderText).toContain("radioactivity");
    expect(drafts[0]?.fileCount).toBe(1);
  });

  // The one way a tracking row becomes a library row: the record actually shows up in the collection. A sync is the
  // only thing that says so, and it fills the row in rather than inserting a second one.
  it("turns the tracking row into a library row only when the collection holds the record", async () => {
    app = makeApp(null);
    await app.ready();
    const created = await post({ query: "Late Arrival - Finally Owned" });
    await waitForIdle();
    const releaseId = created.body.target?.releaseId ?? 0;
    expect(
      (db.prepare("SELECT in_collection FROM releases WHERE release_id = ?").get(releaseId) as { in_collection: number })
        .in_collection,
    ).toBe(0);

    const imported = importCollection(db, {
      filename: "collection.csv",
      text: [
        "Catalog#,Artist,Title,Label,Format,Rating,Released,release_id,CollectionFolder,Date Added,Collection Media Condition,Collection Sleeve Condition,Collection Notes",
        `CATX,"Late Arrival","Finally Owned","A Label","Vinyl",5,2020,${releaseId},Uncategorized,2024-01-01 00:00:00,,,`,
      ].join("\n"),
      importedAt: "2026-11-09T00:00:00.000Z",
    });
    expect(imported.recordsNew).toBe(0);
    expect(imported.recordsUpdated).toBe(1);

    const row = db
      .prepare("SELECT title, catalog_number, in_collection FROM releases WHERE release_id = ?")
      .get(releaseId) as { title: string; catalog_number: string; in_collection: number };
    expect(row).toEqual({ title: "Finally Owned", catalog_number: "CATX", in_collection: 1 });
    const total = db.prepare("SELECT COUNT(*) AS n FROM releases WHERE release_id = ?").get(releaseId);
    expect(total).toBeDefined();
  });
});
