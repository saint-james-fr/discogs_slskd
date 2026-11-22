import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { API_ERROR } from "../src/http/api-errors.ts";
import { createMemoryTelemetry, type MemoryTelemetry } from "./helpers/memory-telemetry.ts";
import { createMemoryClock } from "./helpers/memory-clock.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { parseCollectionCsv } from "../src/import/parse-collection-csv.ts";
import type { ListReleasesResult } from "../src/releases/list-releases.ts";
import type { ReleaseDetail } from "../src/releases/release-detail.ts";
import type { Resolution } from "../src/search/resolution.ts";
import { createFakeDiscogsClient } from "./helpers/fake-discogs.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
// Counted from the fixture, so trimming it never needs a numeric edit here.
const RELEASES = parseCollectionCsv(fixtureText).records.length;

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

// A clock whose given peers are skipped as offline, so the list reads them the way the bulk action does.
const skippedClock = (...usernames: string[]) => {
  const clock = createMemoryClock();
  for (const username of usernames) void clock.skipPeer(username, 60 * 60_000);
  return clock;
};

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
    app = buildApp(db, { config, telemetry: createMemoryTelemetry() });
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
    expect(body.total).toBe(RELEASES);
    expect(body.collectionTotal).toBe(RELEASES);
    expect(body.counts.not_searched).toBe(RELEASES);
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
    expect(body.counts.not_searched).toBe(RELEASES - 2);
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
    expect(percent.total).toBeLessThan(RELEASES);
    expect(
      percent.items.every((item) =>
        [item.artist, item.title, item.label ?? "", item.catalogNumber]
          .some((field) => field.includes("%")),
      ),
    ).toBe(true);
  });

  it("marks a release whose every candidate is below the quality floor", async () => {
    const releaseId = 1690915;
    const seed = (tier: string): void => {
      const searchId = Number(
        db
          .prepare(
            "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 'seed', 'q', 'completed', '2026-10-21T00:00:00.000Z')",
          )
          .run(releaseId).lastInsertRowid,
      );
      db.prepare(
        `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength)
         VALUES (?, ?, 'peer', 'dir', 1, 1000, ?, 1, 'strong')`,
      ).run(searchId, releaseId, tier);
    };
    db.prepare("UPDATE releases SET status = 'candidates_found' WHERE release_id = ?").run(releaseId);

    // No floor set: nothing is flagged, however low the tier.
    seed("mp3_low");
    let body = (await app.inject({ method: "GET", url: `/api/releases?status=candidates_found` })).json<ListReleasesResult>();
    expect(body.items.find((row) => row.releaseId === releaseId)?.allCandidatesBelowFloor).toBe(false);

    // A floor of FLAC flags a lone 320 kbps candidate.
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality_floor', 'flac')").run();
    body = (await app.inject({ method: "GET", url: `/api/releases?status=candidates_found` })).json<ListReleasesResult>();
    expect(body.items.find((row) => row.releaseId === releaseId)?.allCandidatesBelowFloor).toBe(true);

    // One candidate at the floor is enough to clear the flag.
    seed("flac");
    body = (await app.inject({ method: "GET", url: `/api/releases?status=candidates_found` })).json<ListReleasesResult>();
    expect(body.items.find((row) => row.releaseId === releaseId)?.allCandidatesBelowFloor).toBe(false);
  });

  // The flag must answer the question the bulk action asks: is the source Download best would send below the floor?
  // A higher tier that ranks below the top on another criterion (here a suspect size check; on a real collection a
  // single-file WAV from a demoted peer, Juniper - Theories EP) used to clear the flag while the bulk refused the
  // release, so the row offered a Download button that left it in the list.
  it("flags a release whose best candidate is below the floor even when a higher tier ranks below it", async () => {
    const releaseId = 1690915;
    const searchId = Number(
      db
        .prepare(
          "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 'seed', 'q', 'completed', '2026-10-21T00:00:00.000Z')",
        )
        .run(releaseId).lastInsertRowid,
    );
    const seed = (peer: string, tier: string, checkVerdict: string, files: number): void => {
      db.prepare(
        `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
         VALUES (?, ?, ?, 'dir', ?, 1000, ?, 1, 'strict', ?)`,
      ).run(searchId, releaseId, peer, files, tier, checkVerdict);
    };
    db.prepare("UPDATE releases SET status = 'candidates_found' WHERE release_id = ?").run(releaseId);
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality_floor', 'flac')").run();
    // Rank 1 is the clean mp3_low folder: the suspect WAV goes last whatever its tier.
    seed("suspect-peer", "wav", "suspect", 1);
    seed("clean-peer", "mp3_low", "clean", 4);

    const body = (await app.inject({ method: "GET", url: `/api/releases?status=candidates_found` })).json<ListReleasesResult>();
    expect(body.items.find((row) => row.releaseId === releaseId)?.allCandidatesBelowFloor).toBe(true);
  });

  // The bulk skips a peer flagged offline and sends the next source (R1). The flag must skip it too, or a row shows a
  // Download button for a release the bulk then refuses: Various - The Lords Of Svek [Part 3] on a real collection,
  // whose rank 1 sat at 320 while offline and whose next source was a low MP3.
  it("ignores an offline peer exactly as the bulk does when deciding the flag", async () => {
    const releaseId = 1690915;
    const searchId = Number(
      db
        .prepare(
          "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, 'seed', 'q', 'completed', '2026-10-21T00:00:00.000Z')",
        )
        .run(releaseId).lastInsertRowid,
    );
    const seed = (peer: string, tier: string, speed: number): void => {
      db.prepare(
        `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, upload_speed, score, match_strength)
         VALUES (?, ?, ?, 'dir', 4, 1000, ?, ?, 1, 'strict')`,
      ).run(searchId, releaseId, peer, tier, speed);
    };
    db.prepare("UPDATE releases SET status = 'candidates_found' WHERE release_id = ?").run(releaseId);
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality_floor', 'mp3_320')").run();
    // The 320 peer is rank 1 on upload speed; the low MP3 is rank 2. With nobody skipped the release is downloadable.
    seed("fast-peer", "mp3_320", 9000);
    seed("slow-peer", "mp3_low", 10);

    let body = (await app.inject({ method: "GET", url: `/api/releases?status=candidates_found` })).json<ListReleasesResult>();
    expect(body.items.find((row) => row.releaseId === releaseId)?.allCandidatesBelowFloor).toBe(false);

    // Same database, but the 320 peer is skipped as offline: the bulk would now land on the low MP3 and refuse.
    const offline = buildApp(db, { config, telemetry: createMemoryTelemetry(), clock: skippedClock("fast-peer") });
    await offline.ready();
    body = (await offline.inject({ method: "GET", url: `/api/releases?status=candidates_found` })).json<ListReleasesResult>();
    expect(body.items.find((row) => row.releaseId === releaseId)?.allCandidatesBelowFloor).toBe(true);
    await offline.close();
  });

  it("rejects an unknown status filter", async () => {    const response = await app.inject({ method: "GET", url: "/api/releases?status=nope" });
    expect(response.statusCode).toBe(400);
  });

  // The panel and the resolution dialog both go through this route to fill a release that has no stored tracklist.
  it("fetches a release's tracklist once and stores its index entries, not just its plain tracks", async () => {
    const releaseId = 1690915;
    const client = createFakeDiscogsClient({
      tracklists: new Map([
        [
          releaseId,
          [
            { type_: "heading", position: "", title: "Side A", duration: "" },
            { type_: "track", position: "A1", title: "One", duration: "" },
            { type_: "index", position: "", title: "Suite", duration: "", sub_tracks: [{ position: "A2", title: "Part Two" }] },
          ],
        ],
      ]),
    });
    const withDiscogs = buildApp(db, { config: { ...config, discogs: { username: "u", token: "t" } }, telemetry: createMemoryTelemetry(), discogsClient: client });
    await withDiscogs.ready();

    const first = await withDiscogs.inject({ method: "POST", url: `/api/releases/${releaseId}/tracklist` });
    expect(first.statusCode).toBe(200);
    expect(first.json<Resolution>().tracklist).toEqual([
      { position: "A1", title: "One" },
      { position: "A2", title: "Part Two" },
    ]);

    // Stored now, so a second open does not spend another Discogs request.
    await withDiscogs.inject({ method: "POST", url: `/api/releases/${releaseId}/tracklist` });
    expect(client.fetchReleaseCalls).toEqual([releaseId]);
    await withDiscogs.close();
  });

  it("answers 503 for a tracklist when no Discogs token is configured", async () => {
    const response = await app.inject({ method: "POST", url: "/api/releases/1690915/tracklist" });
    expect(response.statusCode).toBe(503);
  });

  it("rejects out-of-range paging", async () => {
    const tooBig = await app.inject({ method: "GET", url: "/api/releases?limit=501" });
    const negative = await app.inject({ method: "GET", url: "/api/releases?offset=-1" });
    expect(tooBig.statusCode).toBe(400);
    expect(negative.statusCode).toBe(400);
  });

  it("returns the configured batch size and the default page size", async () => {
    const response = await app.inject({ method: "GET", url: "/api/config" });
    expect(response.json()).toEqual({
      batchSize: 25,
      searchConcurrency: 2,
      pageSize: 100,
      discogsConfigured: false,
      autoHunt: null,
    });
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
    app = buildApp(db, { config, telemetry: createMemoryTelemetry() });
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/api/releases?status=searching" });
    expect(response.json<ListReleasesResult>().items.map((item) => item.releaseId)).toEqual([1690915]);
  });

  describe("countdown and superseded files", () => {
    const RELEASE = 1690915;
    const ONE = "01 One.flac";
    const TWO = "02 Two.flac";
    let telemetry: MemoryTelemetry;
    const now = new Date();

    beforeEach(async () => {
      telemetry = createMemoryTelemetry();
      await app.close();
      app = buildApp(db, { config, telemetry });
      await app.ready();
    });

    // A completed search: one candidate per peer, each sharing the same tracks. Returns the file id per peer and track.
    const seedSearch = (
      peers: { username: string; freeSlots: number }[],
      tracks: string[],
    ): Map<string, number> => {
      const searchId = Number(
        db
          .prepare(
            "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at, finished_at) VALUES (?, 'seed', 'seed', 'completed', ?, ?)",
          )
          .run(RELEASE, now.toISOString(), now.toISOString()).lastInsertRowid,
      );
      const files = new Map<string, number>();
      for (const peer of peers) {
        const candidateId = Number(
          db
            .prepare(
              `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes,
                 quality_tier, upload_speed, free_upload_slots, queue_length, score, match_strength)
               VALUES (?, ?, ?, 'Music\\Album', ?, ?, 'flac', 1, ?, 0, 1, 'strong')`,
            )
            .run(searchId, RELEASE, peer.username, tracks.length, tracks.length * 1000, peer.freeSlots).lastInsertRowid,
        );
        for (const track of tracks) {
          const fileId = Number(
            db
              .prepare(
                "INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (?, ?, 1000, 'flac')",
              )
              .run(candidateId, `Music\\Album\\${track}`).lastInsertRowid,
          );
          files.set(`${peer.username}|${track}`, fileId);
        }
      }
      return files;
    };

    // A download row in a given state. A queued row also gets a queue clock in telemetry, unless progressChangedAt is null.
    const seedDownload = (
      fileId: number,
      state: string,
      progressChangedAt: Date | null,
      hedgeOf: number | null = null,
    ): number => {
      const id = Number(
        db
          .prepare(
            "INSERT INTO downloads (release_id, candidate_file_id, state, staging_dir, slskd_batch_id, hedge_of, updated_at) VALUES (?, ?, ?, ?, 'batch-1', ?, ?)",
          )
          .run(RELEASE, fileId, state, `release-${RELEASE}/batch-1`, hedgeOf, now.toISOString()).lastInsertRowid,
      );
      if (progressChangedAt !== null) {
        telemetry.samples.set(id, {
          batchId: "batch-1",
          bytesTransferred: null,
          percentComplete: null,
          speedBps: null,
          progressSampledAt: null,
          slskdState: "Queued, Remotely",
          progressChangedAt: progressChangedAt.toISOString(),
        });
      }
      return id;
    };

    const enableHedging = (): void => {
      db.prepare("INSERT INTO settings (key, value) VALUES ('hedge_enabled', '1')").run();
    };

    const detailDownloads = async () =>
      (await app.inject({ method: "GET", url: `/api/releases/${RELEASE}` })).json<ReleaseDetail>().downloads;

    const secondsAgo = (seconds: number): Date => new Date(Date.now() - seconds * 1000);

    it("a queued file with a second source moves on by a hedge 45 seconds after its queue started", async () => {
      const files = seedSearch(
        [
          { username: "peer-a", freeSlots: 1 },
          { username: "peer-b", freeSlots: 1 },
        ],
        [ONE],
      );
      enableHedging();
      const started = secondsAgo(10);
      seedDownload(files.get(`peer-a|${ONE}`) as number, "queued", started);

      const [row] = await detailDownloads();

      expect(row).toMatchObject({ movesOnKind: "hedge", movesOnAt: new Date(started.getTime() + 45_000).toISOString() });
    });

    it("a queued file with no second source gives up at the queue limit", async () => {
      const files = seedSearch([{ username: "peer-a", freeSlots: 1 }], [ONE]);
      enableHedging();
      const started = secondsAgo(10);
      seedDownload(files.get(`peer-a|${ONE}`) as number, "queued", started);

      const [row] = await detailDownloads();

      expect(row).toMatchObject({ movesOnKind: "give_up", movesOnAt: new Date(started.getTime() + 300_000).toISOString() });
    });

    it("with hedging off, a file gives up at the queue limit even when a second source exists", async () => {
      const files = seedSearch(
        [
          { username: "peer-a", freeSlots: 1 },
          { username: "peer-b", freeSlots: 1 },
        ],
        [ONE],
      );
      const started = secondsAgo(10);
      seedDownload(files.get(`peer-a|${ONE}`) as number, "queued", started);

      const [row] = await detailDownloads();

      expect(row?.movesOnKind).toBe("give_up");
    });

    it("a second source with no free upload slot does not count as a hedge", async () => {
      const files = seedSearch(
        [
          { username: "peer-a", freeSlots: 1 },
          { username: "peer-b", freeSlots: 0 },
        ],
        [ONE],
      );
      enableHedging();
      seedDownload(files.get(`peer-a|${ONE}`) as number, "queued", secondsAgo(10));

      const [row] = await detailDownloads();

      expect(row?.movesOnKind).toBe("give_up");
    });

    it("a superseded file has no countdown and names the file that replaced it", async () => {
      const files = seedSearch(
        [
          { username: "peer-a", freeSlots: 1 },
          { username: "peer-b", freeSlots: 1 },
        ],
        [ONE],
      );
      const primary = seedDownload(files.get(`peer-a|${ONE}`) as number, "superseded", null);
      const hedge = seedDownload(files.get(`peer-b|${ONE}`) as number, "completed", null, primary);

      const downloads = await detailDownloads();

      expect(downloads.find((row) => row.id === primary)).toMatchObject({
        movesOnAt: null,
        movesOnKind: null,
        replacementId: hedge,
        replacedBy: "peer-b",
      });
      // The winning hedge is not superseded, so it names nothing.
      expect(downloads.find((row) => row.id === hedge)).toMatchObject({ replacementId: null, replacedBy: null });
    });

    it("while Redis is down a queued file is paused, not timed", async () => {
      const files = seedSearch([{ username: "peer-a", freeSlots: 1 }], [ONE]);
      seedDownload(files.get(`peer-a|${ONE}`) as number, "queued", secondsAgo(10));
      telemetry.down = true;

      const [row] = await detailDownloads();

      expect(row).toMatchObject({ movesOnKind: "paused", movesOnAt: null });
    });

    it("the release shows the earliest deadline among its queued files, not the first file's", async () => {
      const files = seedSearch([{ username: "peer-a", freeSlots: 1 }], [ONE, TWO]);
      // The first file's clock started 10 s ago, so it gives up in 290 s. The second started 200 s ago: 100 s.
      seedDownload(files.get(`peer-a|${ONE}`) as number, "queued", secondsAgo(10));
      seedDownload(files.get(`peer-a|${TWO}`) as number, "queued", secondsAgo(200));

      const detail = (await app.inject({ method: "GET", url: `/api/releases/${RELEASE}` })).json<ReleaseDetail>();

      expect(detail.release.movesOn?.kind).toBe("give_up");
      const earliest = Math.min(...detail.downloads.map((row) => Date.parse(row.movesOnAt ?? "")));
      expect(Date.parse(detail.release.movesOn?.at ?? "")).toBe(earliest);
    });

    it("superseded files are not counted in the release's progress", async () => {
      const files = seedSearch(
        [
          { username: "peer-a", freeSlots: 1 },
          { username: "peer-b", freeSlots: 1 },
        ],
        [ONE],
      );
      const primary = seedDownload(files.get(`peer-a|${ONE}`) as number, "superseded", null);
      seedDownload(files.get(`peer-b|${ONE}`) as number, "completed", null, primary);
      db.prepare("UPDATE releases SET status = 'downloaded' WHERE release_id = ?").run(RELEASE);

      const list = (await app.inject({ method: "GET", url: "/api/releases?status=downloaded" })).json<ListReleasesResult>();
      const item = list.items.find((entry) => entry.releaseId === RELEASE);

      expect(item?.progress).toMatchObject({ filesTotal: 1, filesDone: 1 });
    });
  });

  describe("genres and sort", () => {
    // Three releases, enriched by hand: the enrichment pass needs the network and is tested on its own.
    const enrich = (releaseId: number, genres: string[], styles: string[] = []): void => {
      db.prepare("UPDATE releases SET genres = ?, styles = ? WHERE release_id = ?").run(
        JSON.stringify(genres),
        JSON.stringify(styles),
        releaseId,
      );
    };

    it("returns genres and styles with each release", async () => {
      // EES008 is release 5617147 (Richard Sen — Ghost Train).
      enrich(5617147, ["Funk", "Soul"], ["Boogie"]);
      const body = (
        await app.inject({ method: "GET", url: "/api/releases?q=EES008" })
      ).json<ListReleasesResult>();
      expect(body.items[0]?.genres).toEqual(["Funk", "Soul"]);
      expect(body.items[0]?.styles).toEqual(["Boogie"]);
    });

    it("reads an unenriched release as an empty list, not null", async () => {
      const body = (
        await app.inject({ method: "GET", url: "/api/releases?q=EES008" })
      ).json<ListReleasesResult>();
      expect(body.items[0]?.genres).toEqual([]);
      expect(body.items[0]?.styles).toEqual([]);
      // No artwork yet either, which the row renders as an empty cover cell rather than a broken image.
      expect(body.items[0]?.thumbUrl).toBeNull();
    });

    it("carries the thumbnail for a row that has one", async () => {
      db.prepare("UPDATE releases SET thumb_url = ? WHERE release_id = ?").run(
        "https://i.discogs.com/thumb.jpg",
        5617147,
      );
      const body = (
        await app.inject({ method: "GET", url: "/api/releases?q=EES008" })
      ).json<ListReleasesResult>();
      expect(body.items[0]?.thumbUrl).toBe("https://i.discogs.com/thumb.jpg");
    });

    it("filters by genre, OR within the row", async () => {
      enrich(1690915, ["Funk"]);
      enrich(5617147, ["House"]);

      const funk = (await app.inject({ method: "GET", url: "/api/releases?genres=Funk" })).json<ListReleasesResult>();
      expect(funk.items.map((item) => item.releaseId)).toEqual([1690915]);

      const both = (
        await app.inject({ method: "GET", url: "/api/releases?genres=Funk&genres=House" })
      ).json<ListReleasesResult>();
      expect(both.total).toBe(2);
    });

    it("counts genres per release and ignores the genre filter for its own counts", async () => {
      enrich(1690915, ["Funk", "Soul"]);
      enrich(5617147, ["House"]);
      const body = (await app.inject({ method: "GET", url: "/api/releases?genres=House" })).json<ListReleasesResult>();
      // The list is filtered, but the counts still describe everything, so the row does not collapse.
      expect(body.total).toBe(1);
      expect(body.genreCounts).toMatchObject({ Funk: 1, Soul: 1, House: 1 });
    });

    it("ANDs the genre filter with the decade filter", async () => {
      enrich(1690915, ["Funk"]);
      // 1690915 is from 1984, so the 1990s decade must exclude it.
      const wrong = (
        await app.inject({ method: "GET", url: "/api/releases?genres=Funk&decades=1990" })
      ).json<ListReleasesResult>();
      expect(wrong.total).toBe(0);
      const right = (
        await app.inject({ method: "GET", url: "/api/releases?genres=Funk&decades=1980" })
      ).json<ListReleasesResult>();
      expect(right.total).toBe(1);
    });

    it("sorts by in_library_at for downloaded releases, newest first", async () => {
      const pair = db
        .prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 2")
        .all() as { release_id: number }[];
      const [a, b] = pair;
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      const older = "2024-01-01 10:00:00";
      const newer = "2025-06-01 12:00:00";
      db.prepare(
        `UPDATE releases SET status = 'downloaded', in_library_at = ?, updated_at = ? WHERE release_id = ?`,
      ).run(older, older, a!.release_id);
      db.prepare(
        `UPDATE releases SET status = 'downloaded', in_library_at = ?, updated_at = ? WHERE release_id = ?`,
      ).run(newer, newer, b!.release_id);
      const body = (
        await app.inject({ method: "GET", url: "/api/releases?sort=in_library&status=downloaded&limit=10" })
      ).json<ListReleasesResult>();
      expect(body.items[0]?.releaseId).toBe(b!.release_id);
    });

    it("sorts by added date, newest first, and by year with unknown years last", async () => {
      const added = (
        await app.inject({ method: "GET", url: "/api/releases?sort=added&limit=3" })
      ).json<ListReleasesResult>();
      const dates = added.items.map((item) => item.releaseId);
      // The fixture's newest additions are known; the first row must be the most recent date_added.
      const firstAdded = db
        .prepare("SELECT date_added FROM releases ORDER BY date_added DESC LIMIT 1")
        .get() as { date_added: string };
      const expected = db
        .prepare("SELECT release_id FROM releases WHERE date_added = ? ORDER BY artist_normalized COLLATE NOCASE LIMIT 1")
        .get(firstAdded.date_added) as { release_id: number };
      expect(dates[0]).toBe(expected.release_id);

      const byYear = (
        await app.inject({ method: "GET", url: "/api/releases?sort=year&limit=500" })
      ).json<ListReleasesResult>();
      const years = byYear.items.map((item) => item.releasedYear);
      const firstNull = years.indexOf(null);
      if (firstNull !== -1) expect(years.slice(firstNull).every((year) => year === null)).toBe(true);
    });

    it("sorts by last search and last status change", async () => {
      const pair = db
        .prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 2")
        .all() as { release_id: number }[];
      const [olderRelease, newerRelease] = pair;
      expect(olderRelease).toBeDefined();
      expect(newerRelease).toBeDefined();
      const olderSearch = "2024-01-01 10:00:00";
      const newerSearch = "2025-06-01 10:00:00";
      db.prepare(
        `INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at)
         VALUES (?, 's1', 'a', 'completed', 0, ?, ?)`,
      ).run(olderRelease!.release_id, olderSearch, olderSearch);
      db.prepare(
        `INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at)
         VALUES (?, 's2', 'b', 'completed', 0, ?, ?)`,
      ).run(newerRelease!.release_id, newerSearch, newerSearch);
      const bySearch = (
        await app.inject({ method: "GET", url: "/api/releases?sort=searched&limit=500" })
      ).json<ListReleasesResult>();
      const idxOlder = bySearch.items.findIndex((item) => item.releaseId === olderRelease!.release_id);
      const idxNewer = bySearch.items.findIndex((item) => item.releaseId === newerRelease!.release_id);
      expect(idxNewer).toBeGreaterThan(-1);
      expect(idxOlder).toBeGreaterThan(-1);
      expect(idxNewer).toBeLessThan(idxOlder);

      db.prepare("UPDATE releases SET updated_at = ? WHERE release_id = ?").run(
        "2026-01-01 10:00:00",
        olderRelease!.release_id,
      );
      db.prepare("UPDATE releases SET updated_at = ? WHERE release_id = ?").run(
        "2025-01-01 10:00:00",
        newerRelease!.release_id,
      );
      const byUpdated = (
        await app.inject({ method: "GET", url: "/api/releases?sort=updated&limit=500" })
      ).json<ListReleasesResult>();
      const updatedOlder = byUpdated.items.findIndex((item) => item.releaseId === olderRelease!.release_id);
      const updatedNewer = byUpdated.items.findIndex((item) => item.releaseId === newerRelease!.release_id);
      expect(updatedOlder).toBeLessThan(updatedNewer);
    });

    it("rejects an unknown sort instead of interpolating it", async () => {
      const response = await app.inject({ method: "GET", url: "/api/releases?sort=id;DROP TABLE releases" });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: API_ERROR.invalidListSort });
    });

    it("returns an empty list for a genre nothing has", async () => {
      const body = (await app.inject({ method: "GET", url: "/api/releases?genres=Polka" })).json<ListReleasesResult>();
      expect(body.total).toBe(0);
      expect(body.items).toEqual([]);
    });

    it("filters by style, and counts styles per release", async () => {
      db.prepare("UPDATE releases SET styles = ? WHERE release_id = ?").run(JSON.stringify(["Deep House"]), 1690915);
      db.prepare("UPDATE releases SET styles = ? WHERE release_id = ?").run(JSON.stringify(["Disco"]), 5617147);

      const body = (
        await app.inject({ method: "GET", url: "/api/releases?styles=Deep%20House" })
      ).json<ListReleasesResult>();
      expect(body.total).toBe(1);
      expect(body.items[0]?.releaseId).toBe(1690915);
      // The style facet describes everything, not only the filtered list.
      expect(body.styleCounts).toMatchObject({ "Deep House": 1, Disco: 1 });
    });

    it("ANDs a style filter with the genre filter", async () => {
      db.prepare("UPDATE releases SET genres = ?, styles = ? WHERE release_id = ?").run(
        JSON.stringify(["Electronic"]),
        JSON.stringify(["Deep House"]),
        1690915,
      );
      db.prepare("UPDATE releases SET genres = ?, styles = ? WHERE release_id = ?").run(
        JSON.stringify(["Electronic"]),
        JSON.stringify(["Disco"]),
        5617147,
      );

      const narrowed = (
        await app.inject({
          method: "GET",
          url: "/api/releases?genres=Electronic&styles=Disco",
        })
      ).json<ListReleasesResult>();
      expect(narrowed.total).toBe(1);
      expect(narrowed.items[0]?.releaseId).toBe(5617147);
      // The style facet inside Electronic offers both, so the row does not collapse to the chosen style.
      expect(narrowed.styleCounts).toMatchObject({ Disco: 1, "Deep House": 1 });
    });

    it("rejects an over-long style filter", async () => {
      const many = Array.from({ length: 25 }, (_, index) => `styles=S${index}`).join("&");
      const response = await app.inject({ method: "GET", url: `/api/releases?${many}` });
      expect(response.statusCode).toBe(400);
    });

    // A real Discogs genre contains a comma, so it cannot be comma-joined. This is the case that broke.
    it("filters on a genre whose name contains a comma", async () => {
      enrich(1690915, ["Folk, World, & Country"]);
      enrich(5617147, ["House"]);
      const body = (
        await app.inject({
          method: "GET",
          url: `/api/releases?genres=${encodeURIComponent("Folk, World, & Country")}`,
        })
      ).json<ListReleasesResult>();
      expect(body.total).toBe(1);
      expect(body.items[0]?.releaseId).toBe(1690915);
    });

    it("matches several genres sent as repeated params", async () => {
      enrich(1690915, ["Funk"]);
      enrich(5617147, ["House"]);
      const body = (
        await app.inject({ method: "GET", url: "/api/releases?genres=Funk&genres=House" })
      ).json<ListReleasesResult>();
      expect(body.total).toBe(2);
    });
  });

  describe("short albums", () => {
    const TRACKS = JSON.stringify([
      { position: "1", title: "One" },
      { position: "2", title: "Two" },
      { position: "3", title: "Three" },
    ]);

    // A downloaded release with a stored tracklist and the given files on disk.
    const downloaded = (releaseId: number, files: readonly string[]): void => {
      db.prepare("UPDATE releases SET status = 'downloaded', tracklist = ? WHERE release_id = ?").run(TRACKS, releaseId);
      for (const name of files) {
        db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, ?)").run(
          `/lib/${releaseId}/${name}`,
          releaseId,
        );
      }
    };

    it("counts only albums on disk that are short, and offers them as a list", async () => {
      downloaded(1690915, ["01 One.flac"]);
      downloaded(5617147, ["01 One.flac", "02 Two.flac", "03 Three.flac"]);

      const body = (await app.inject({ method: "GET", url: "/api/releases?coverage=short" })).json<ListReleasesResult>();
      expect(body.shortAlbumCount).toBe(1);
      expect(body.items.map((item) => item.releaseId)).toEqual([1690915]);
    });

    it("reports the count when asked, so the tab can appear before it is clicked", async () => {
      downloaded(1690915, ["01 One.flac"]);
      const body = (await app.inject({ method: "GET", url: "/api/releases?shortCount=1" })).json<ListReleasesResult>();
      expect(body.shortAlbumCount).toBe(1);
    });

    it("leaves the count out of an ordinary read, so a keystroke does not pay for a coverage pass", async () => {
      downloaded(1690915, ["01 One.flac"]);
      const body = (await app.inject({ method: "GET", url: "/api/releases?q=2000" })).json<ListReleasesResult>();
      expect(body.shortAlbumCount).toBeUndefined();
    });

    it("is zero when every downloaded album is complete", async () => {
      downloaded(5617147, ["01 One.flac", "02 Two.flac", "03 Three.flac"]);
      const body = (await app.inject({ method: "GET", url: "/api/releases?coverage=short" })).json<ListReleasesResult>();
      expect(body.shortAlbumCount).toBe(0);
      expect(body.items).toHaveLength(0);
    });

    it("never calls an album short without a stored tracklist to measure against", async () => {
      db.prepare("UPDATE releases SET status = 'downloaded' WHERE release_id = 1690915").run();
      db.prepare("INSERT INTO library_files (path, release_id) VALUES ('/lib/a.flac', 1690915)").run();
      const body = (await app.inject({ method: "GET", url: "/api/releases?coverage=short" })).json<ListReleasesResult>();
      expect(body.items).toHaveLength(0);
    });

    it("ignores an unknown coverage value rather than erroring", async () => {
      const response = await app.inject({ method: "GET", url: "/api/releases?coverage=nonsense" });
      expect(response.statusCode).toBe(200);
      expect(response.json<ListReleasesResult>().total).toBe(RELEASES);
    });

    // The "best source" subquery used to re-materialize a GROUP BY over every search, per row: 2.7s on a 2k
    // collection, so the library showed zero rows until it finished. It must stay a plain indexed lookup.
    it("reads a downloaded album with no tracklist without scanning every search", async () => {
      db.prepare("UPDATE releases SET status = 'downloaded', tracklist = NULL WHERE release_id = 1690915").run();
      db.prepare("INSERT INTO library_files (path, release_id) VALUES ('/lib/a.flac', 1690915)").run();
      const insertSearch = db.prepare(
        "INSERT INTO searches (release_id, slskd_search_id, query, state, started_at) VALUES (?, ?, 'q', ?, '2026-01-01')",
      );
      const insertCandidate = db.prepare(
        `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes,
                                 quality_tier, score, match_strength)
         VALUES (?, ?, 'peer', '/dir', 3, 1000, 'flac', 1, 'strong')`,
      );
      // Enough history that a full scan is unmistakable.
      for (let index = 0; index < 3000; index += 1) {
        const id = Number(insertSearch.run(5617147, `s-${index}`, "completed").lastInsertRowid);
        insertCandidate.run(id, 5617147);
      }
      const lastSearch = Number(insertSearch.run(1690915, "s-final", "completed").lastInsertRowid);
      insertCandidate.run(lastSearch, 1690915);

      const startedAt = performance.now();
      const response = await app.inject({ method: "GET", url: "/api/releases?limit=100" });
      const elapsed = performance.now() - startedAt;

      expect(response.statusCode).toBe(200);
      expect(elapsed).toBeLessThan(1500);
    });
  });
});
