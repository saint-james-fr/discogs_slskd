import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import {
  GB_BYTES,
  formatGb,
  readDiskSpace,
  requireFreeSpace,
  statfsFreeSpace,
  type FreeSpaceReader,
} from "../src/downloads/disk-guard.ts";
import { DownloadError } from "../src/downloads/queue-downloads.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import {
  DEFAULT_DISK_SPACE_SETTINGS,
  loadDiskSpaceSettings,
  saveDiskSpaceSettings,
} from "../src/settings/disk-space-settings.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");

// A reader that answers per folder, so a test can put the downloads and the library on different volumes.
const readerFor =
  (spaces: { downloads?: number | null; library?: number | null }): FreeSpaceReader =>
  (dir) => {
    const key = dir.includes("library") ? "library" : "downloads";
    const free = spaces[key];
    if (free === null || free === undefined) return null;
    return { freeBytes: free, totalBytes: 1_000 * GB_BYTES };
  };

const makeConfig = (downloadsDir: string, libraryDir: string): AppConfig => ({
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 1_000,
  slskd: null,
  downloadsDir,
  incompleteDir: "",
  libraryDir,
  discogs: null,
});

describe("disk space settings", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => db.close());

  it("starts at 50 GB, enabled", () => {
    expect(loadDiskSpaceSettings(db)).toEqual(DEFAULT_DISK_SPACE_SETTINGS);
    expect(DEFAULT_DISK_SPACE_SETTINGS).toEqual({ enabled: true, minFreeGb: 50 });
  });

  it("stores a new limit and reads it back fresh", () => {
    saveDiskSpaceSettings(db, { minFreeGb: 120 });
    expect(loadDiskSpaceSettings(db).minFreeGb).toBe(120);
    // No restart: the next read sees it, which is what makes a change apply to the next download.
    saveDiskSpaceSettings(db, { enabled: false });
    expect(loadDiskSpaceSettings(db)).toEqual({ enabled: false, minFreeGb: 120 });
  });

  it("refuses a limit that is not a whole number of gigabytes in range", () => {
    expect(() => saveDiskSpaceSettings(db, { minFreeGb: 0 })).toThrow(/minFreeGb/);
    expect(() => saveDiskSpaceSettings(db, { minFreeGb: 1.5 })).toThrow(/minFreeGb/);
    expect(() => saveDiskSpaceSettings(db, { minFreeGb: -5 })).toThrow(/minFreeGb/);
    // A rejected value changes nothing.
    expect(loadDiskSpaceSettings(db).minFreeGb).toBe(DEFAULT_DISK_SPACE_SETTINGS.minFreeGb);
  });

  it("falls back to the default when a stored value is garbage", () => {
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("min_free_disk_gb", "not-a-number");
    expect(loadDiskSpaceSettings(db).minFreeGb).toBe(DEFAULT_DISK_SPACE_SETTINGS.minFreeGb);
  });
});

describe("readDiskSpace", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => db.close());

  const dirs = { downloadsDir: "/downloads", libraryDir: "/library" };

  it("is ok when both volumes have the required room", () => {
    const report = readDiskSpace(db, dirs, readerFor({ downloads: 80 * GB_BYTES, library: 200 * GB_BYTES }));
    expect(report.ok).toBe(true);
    expect(report.minFreeGb).toBe(50);
    expect(report.requiredBytes).toBe(50 * GB_BYTES);
    expect(report.volumes.map((volume) => volume.id)).toEqual(["downloads", "library"]);
    // The tightest readable volume is what a warning would name.
    expect(report.tightest?.id).toBe("downloads");
  });

  it("is not ok when the downloads volume is below the limit, even if the library is fine", () => {
    const report = readDiskSpace(db, dirs, readerFor({ downloads: 12 * GB_BYTES, library: 500 * GB_BYTES }));
    expect(report.ok).toBe(false);
    expect(report.tightest).toMatchObject({ id: "downloads", freeBytes: 12 * GB_BYTES });
  });

  it("is not ok when only the library volume is below the limit, because the move needs room too", () => {
    const report = readDiskSpace(db, dirs, readerFor({ downloads: 500 * GB_BYTES, library: 3 * GB_BYTES }));
    expect(report.ok).toBe(false);
    expect(report.tightest?.id).toBe("library");
  });

  it("treats an unreadable volume as unknown, never as full", () => {
    const report = readDiskSpace(db, dirs, readerFor({ downloads: null, library: 500 * GB_BYTES }));
    expect(report.ok).toBe(true);
    const downloads = report.volumes.find((volume) => volume.id === "downloads");
    expect(downloads?.freeBytes).toBeNull();
    // An unreadable volume is not eligible to be "tightest", since it has no number.
    expect(report.tightest?.id).toBe("library");
  });

  it("passes when every volume is unreadable", () => {
    expect(readDiskSpace(db, dirs, readerFor({ downloads: null, library: null })).ok).toBe(true);
  });

  it("lets everything through when the guard is off", () => {
    saveDiskSpaceSettings(db, { enabled: false });
    const report = readDiskSpace(db, dirs, readerFor({ downloads: 1 * GB_BYTES, library: 1 * GB_BYTES }));
    expect(report.ok).toBe(true);
    expect(report.enabled).toBe(false);
    expect(() => requireFreeSpace(db, dirs, readerFor({ downloads: 1 * GB_BYTES, library: 1 * GB_BYTES }))).not.toThrow();
  });

  it("skips a folder that is not configured rather than reporting it as zero", () => {
    const report = readDiskSpace(db, { downloadsDir: "/downloads", libraryDir: "   " }, readerFor({ downloads: 80 * GB_BYTES }));
    expect(report.volumes).toHaveLength(1);
    expect(report.ok).toBe(true);
  });

  it("raises 507 with a message naming the volume and the limit", () => {
    const read = readerFor({ downloads: 12.4 * GB_BYTES, library: 500 * GB_BYTES });
    try {
      requireFreeSpace(db, dirs, read);
      throw new Error("expected a DownloadError");
    } catch (error) {
      expect(error).toBeInstanceOf(DownloadError);
      expect((error as DownloadError).status).toBe(507);
      expect((error as DownloadError).message).toContain("downloads disk");
      expect((error as DownloadError).message).toContain("50 GB");
      expect((error as DownloadError).message).toContain("Settings");
    }
  });
});

describe("formatGb and statfsFreeSpace", () => {
  it("rounds to whole gigabytes above 1 GB and keeps one decimal below", () => {
    expect(formatGb(50 * GB_BYTES)).toBe("50 GB");
    expect(formatGb(0.5 * GB_BYTES)).toBe("0.5 GB");
  });

  it("reads the real volume of a temporary folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "disk-guard-"));
    try {
      const space = statfsFreeSpace(dir);
      expect(space).not.toBeNull();
      expect(space?.freeBytes).toBeGreaterThan(0);
      // Free space can never exceed the volume's size.
      expect(space?.freeBytes).toBeLessThanOrEqual(space?.totalBytes ?? 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns null for a folder that does not exist instead of throwing", () => {
    expect(statfsFreeSpace("/no/such/folder/anywhere")).toBeNull();
  });
});

describe("the settings screen sees the free space", () => {
  let db: DatabaseSync;
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "disk-guard-api-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir);
    // The library folder is created on the first album, but the guard lists it: it has to exist on disk.
    mkdirSync(libraryDir, { recursive: true });
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
    app = buildApp(db, {
      config: makeConfig(downloadsDir, libraryDir),
      telemetry: createMemoryTelemetry(),
      // Injected, so the test never depends on how full the machine running it happens to be.
      freeSpace: readerFor({ downloads: 12 * GB_BYTES, library: 400 * GB_BYTES }),
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("reports the limit, the volumes and the shortfall in GET /api/settings", async () => {
    const response = await app.inject({ method: "GET", url: "/api/settings" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      diskSpace: { enabled: boolean; minFreeGb: number; report: { ok: boolean; volumes: { id: string }[] } };
    };
    expect(body.diskSpace.enabled).toBe(true);
    expect(body.diskSpace.minFreeGb).toBe(50);
    expect(body.diskSpace.report.ok).toBe(false);
    expect(body.diskSpace.report.volumes.map((volume) => volume.id)).toEqual(["downloads", "library"]);
  });

  it("serves the same report from GET /api/disk-space", async () => {
    const response = await app.inject({ method: "GET", url: "/api/disk-space" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { ok: boolean; minFreeGb: number; tightest: { id: string } };
    expect(body.ok).toBe(false);
    expect(body.minFreeGb).toBe(50);
    expect(body.tightest.id).toBe("downloads");
  });

  it("saves a new limit and a new toggle together", async () => {
    const response = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { diskSpace: { minFreeGb: 10, enabled: false } },
    });
    expect(response.statusCode).toBe(200);
    expect(loadDiskSpaceSettings(db)).toEqual({ enabled: false, minFreeGb: 10 });
    // With the guard off, the same tight disk reports ok.
    const after = (response.json() as { diskSpace: { report: { ok: boolean } } }).diskSpace;
    expect(after.report.ok).toBe(true);
  });

  it("rejects an impossible limit and stores nothing", async () => {
    const response = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { diskSpace: { minFreeGb: 0 } },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: expect.stringContaining("Keep between") });
    expect(loadDiskSpaceSettings(db).minFreeGb).toBe(50);
  });

  it("keeps one bad field from saving the others", async () => {
    const response = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { diskSpace: { enabled: true, minFreeGb: 99.5 } },
    });
    expect(response.statusCode).toBe(400);
    expect(loadDiskSpaceSettings(db)).toEqual(DEFAULT_DISK_SPACE_SETTINGS);
  });
});
