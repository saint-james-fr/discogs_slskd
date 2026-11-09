import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import type { AppConfig } from "../src/config.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";
import { createSchema } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import type { ListReleasesResult } from "../src/releases/list-releases.ts";
import { loadMatchSettings } from "../src/settings/match-settings.ts";
import { loadAutoRetrySettings } from "../src/settings/auto-retry-settings.ts";
import { readBuildInfo } from "../src/build-info.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");

const makeConfig = (libraryDir: string): AppConfig => ({
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 30_000,
  slskd: null,
  downloadsDir: "",
  incompleteDir: "",
  libraryDir,
  discogs: null,
});

type App = ReturnType<typeof buildApp>;

describe("settings, downloads view filter and library folder", () => {
  let db: DatabaseSync;
  let app: App;
  let libraryDir: string;
  let settingsDataDir: string;
  const opened: string[] = [];

  beforeEach(async () => {
    libraryDir = mkdtempSync(join(tmpdir(), "library-open-"));
    settingsDataDir = mkdtempSync(join(tmpdir(), "settings-data-"));
    opened.length = 0;
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, {
      filename: "collection.csv",
      text: fixtureText,
      importedAt: "2026-10-20T20:00:00.000Z",
    });
    app = buildApp(db, {
      config: makeConfig(libraryDir),
      dataDir: settingsDataDir,
      telemetry: createMemoryTelemetry(),
      openFolder: (path) => opened.push(path),
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    db.close();
    rmSync(libraryDir, { recursive: true, force: true });
    rmSync(settingsDataDir, { recursive: true, force: true });
  });

  it("returns the default match settings with the limits and library folder", async () => {
    const response = await app.inject({ method: "GET", url: "/api/settings" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      mode: "strict",
      catalogSignal: true,
      tierOrder: ["wav", "flac", "alac", "mp3_320", "mp3_low", "other"],
      floorTier: null,
      pageSize: 100,
      autoRetry: { enabled: true, minutes: 30, escalateOnExhaust: true, maxAttempts: 5 },
      transfers: { stallMinutes: 2, queueWaitMinutes: 5, offlineSkipMinutes: 60 },
      searchTuning: { responseLimit: 100, fileLimit: 10_000 },
      // The real disk is read here: only the stored part and the shape are asserted, never free bytes.
      diskSpace: {
        enabled: true,
        minFreeGb: 50,
        report: expect.objectContaining({
          ok: expect.any(Boolean),
          minFreeGb: 50,
          requiredBytes: 50 * 1024 ** 3,
          volumes: expect.any(Array),
        }),
      },
      batchSize: 25,
      searchConcurrency: 2,
      searchTimeoutMs: 30_000,
      libraryDir,
      downloadsDir: "",
      incompleteDir: "",
      liveRuntime: { batchSize: 25, libraryDir, downloadsDir: "", incompleteDir: "" },
      slskdConfigured: false,
      discogsConfigured: false,
      discogsUsername: null,
      appVersion: readBuildInfo().version,
      commitSha: readBuildInfo().commitSha,
    });
  });

  it("reports when stored batch size differs from the running process", async () => {
    const saved = await app.inject({ method: "PUT", url: "/api/settings", payload: { batchSize: 40 } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      batchSize: 40,
      liveRuntime: { batchSize: 25, libraryDir, downloadsDir: "", incompleteDir: "" },
    });
  });

  it("saves only the fields it receives and the search reads them back", async () => {
    const response = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { mode: "loose", catalogSignal: false },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ mode: "loose", catalogSignal: false });
    expect(loadMatchSettings(db)).toMatchObject({ mode: "loose", catalogSignal: false });

    const partial = await app.inject({ method: "PUT", url: "/api/settings", payload: { mode: "strict" } });
    expect(partial.json()).toMatchObject({ mode: "strict", catalogSignal: false });
  });

  it("saves the page size, and rejects a size that is not offered", async () => {
    const saved = await app.inject({ method: "PUT", url: "/api/settings", payload: { pageSize: 50 } });
    expect(saved.json()).toMatchObject({ pageSize: 50 });
    const config = await app.inject({ method: "GET", url: "/api/config" });
    expect(config.json()).toMatchObject({ pageSize: 50 });

    const other = await app.inject({ method: "PUT", url: "/api/settings", payload: { pageSize: 37 } });
    expect(other.statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/settings" })).json()).toMatchObject({ pageSize: 50 });
  });

  it("saves the quality order and floor, and rejects an order that is not every tier once", async () => {
    const order = ["wav", "flac", "alac", "mp3_320", "mp3_low", "other"];
    const saved = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { tierOrder: order, floorTier: "mp3_320" },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ tierOrder: order, floorTier: "mp3_320" });

    const short = await app.inject({ method: "PUT", url: "/api/settings", payload: { tierOrder: ["wav", "flac"] } });
    expect(short.statusCode).toBe(400);
    const repeat = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { tierOrder: ["wav", "wav", "alac", "mp3_320", "mp3_low", "other"] },
    });
    expect(repeat.statusCode).toBe(400);
    const badFloor = await app.inject({ method: "PUT", url: "/api/settings", payload: { floorTier: "ogg" } });
    expect(badFloor.statusCode).toBe(400);

    // A rejected save leaves the last good values in place.
    expect(loadMatchSettings(db)).toMatchObject({ tierOrder: order, floorTier: "mp3_320" });

    const cleared = await app.inject({ method: "PUT", url: "/api/settings", payload: { floorTier: null } });
    expect(cleared.json()).toMatchObject({ floorTier: null });
  });

  it("saves the auto-retry timer, and rejects a delay that is not a whole number of minutes", async () => {
    const saved = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { autoRetry: { enabled: true, minutes: 45 } },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ autoRetry: { enabled: true, minutes: 45, escalateOnExhaust: true, maxAttempts: 5 } });
    expect(loadAutoRetrySettings(db)).toEqual({ enabled: true, minutes: 45, escalateOnExhaust: true, maxAttempts: 5 });

    // One field at a time changes, like the other settings.
    const onlyEnabled = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { autoRetry: { enabled: false } },
    });
    expect(onlyEnabled.json()).toMatchObject({
      autoRetry: { enabled: false, minutes: 45, escalateOnExhaust: true, maxAttempts: 5 },
    });

    for (const minutes of [0, 1.5, -5, 10_000, "30"]) {
      const bad = await app.inject({ method: "PUT", url: "/api/settings", payload: { autoRetry: { minutes } } });
      expect(bad.statusCode).toBe(400);
    }
    const badEnabled = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { autoRetry: { enabled: "yes" } },
    });
    expect(badEnabled.statusCode).toBe(400);
    expect(loadAutoRetrySettings(db)).toEqual({ enabled: false, minutes: 45, escalateOnExhaust: true, maxAttempts: 5 });
  });

  it("rejects an unknown mode or a non-boolean catalog flag", async () => {    const badMode = await app.inject({ method: "PUT", url: "/api/settings", payload: { mode: "fuzzy" } });
    expect(badMode.statusCode).toBe(400);
    const badFlag = await app.inject({ method: "PUT", url: "/api/settings", payload: { catalogSignal: "yes" } });
    expect(badFlag.statusCode).toBe(400);
    expect(loadMatchSettings(db)).toMatchObject({ mode: "strict", catalogSignal: true });
  });

  it("filters the list to several statuses at once for the Downloads view", async () => {
    const [first, second, third] = db
      .prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 3")
      .all() as { release_id: number }[];
    const setStatus = db.prepare("UPDATE releases SET status = ? WHERE release_id = ?");
    setStatus.run("queued", first?.release_id ?? 0);
    setStatus.run("downloaded", second?.release_id ?? 0);
    setStatus.run("searching", third?.release_id ?? 0);

    const response = await app.inject({
      method: "GET",
      url: "/api/releases?statuses=queued,downloading,downloaded,failed",
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<ListReleasesResult>();
    expect(body.total).toBe(2);
    expect(body.items.map((item) => item.status).sort()).toEqual(["downloaded", "queued"]);
    // Counts stay collection-wide so the tab numbers do not change with the filter.
    expect(body.counts.searching).toBe(1);
  });

  it("rejects an unknown status inside the statuses filter", async () => {
    const response = await app.inject({ method: "GET", url: "/api/releases?statuses=queued,nonsense" });
    expect(response.statusCode).toBe(400);
  });

  it("skips facet counts when facets=0", async () => {
    const response = await app.inject({ method: "GET", url: "/api/releases?limit=10&offset=0&facets=0" });
    expect(response.statusCode).toBe(200);
    const body = response.json<ListReleasesResult>();
    expect(body.decadeCounts).toEqual({});
    expect(body.genreCounts).toEqual({});
    expect(body.styleCounts).toEqual({});
    expect(body.counts.not_searched).toBeGreaterThanOrEqual(0);
  });

  it("opens the library folder, creating it first", async () => {
    const target = join(libraryDir, "not-yet");
    const configured = buildApp(db, {
      config: makeConfig(target),
      telemetry: createMemoryTelemetry(),
      openFolder: (path) => opened.push(path),
    });
    await configured.ready();
    const response = await configured.inject({ method: "POST", url: "/api/library/open" });
    await configured.close();

    expect(response.statusCode).toBe(200);
    expect(existsSync(target)).toBe(true);
    expect(opened).toEqual([target]);
  });

  it("refuses to open a folder when LIBRARY_DIR is empty", async () => {
    const empty = buildApp(db, {
      config: makeConfig(""),
      telemetry: createMemoryTelemetry(),
      openFolder: (path) => opened.push(path),
    });
    await empty.ready();
    const response = await empty.inject({ method: "POST", url: "/api/library/open" });
    await empty.close();

    expect(response.statusCode).toBe(400);
    expect(opened).toEqual([]);
  });

  it("opens the folder of one downloaded release and refuses one without a folder", async () => {
    const albumDir = join(libraryDir, "album");
    mkdirSync(albumDir);
    const releaseId = (db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as {
      release_id: number;
    }).release_id;
    db.prepare("UPDATE releases SET status = 'downloaded', library_path = ? WHERE release_id = ?").run(
      albumDir,
      releaseId,
    );

    const opening = await app.inject({ method: "POST", url: `/api/releases/${releaseId}/open` });
    expect(opening.statusCode).toBe(200);
    expect(opened).toEqual([albumDir]);

    const otherId = (db.prepare("SELECT release_id FROM releases WHERE release_id != ? LIMIT 1").get(releaseId) as {
      release_id: number;
    }).release_id;
    const notDownloaded = await app.inject({ method: "POST", url: `/api/releases/${otherId}/open` });
    expect(notDownloaded.statusCode).toBe(404);
    expect(opened).toEqual([albumDir]);
  });
});
