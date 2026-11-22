import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema, DOWNLOAD_STATE, RELEASE_STATUS } from "../src/db/schema.ts";
import type { FreeSpaceReader } from "../src/downloads/disk-guard.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";
import { pollDownloads } from "../src/downloads/poll-downloads.ts";
import { restoreFalseDiskFailures } from "../src/downloads/heal-volume-outage.ts";
import { reconcileCompletedCopies } from "../src/downloads/reconcile-completed.ts";
import { resetMissingFileDebounceForTests, setMissingFileClockForTests } from "../src/downloads/missing-file-debounce.ts";
import { readVolumeReachability, requireReachableVolumes } from "../src/downloads/volume-reachability.ts";
import { DownloadError } from "../src/downloads/queue-downloads.ts";

describe("volume reachability", () => {
  it("treats a missing library child as reachable when the parent volume is up", async () => {
    const root = mkdtempSync(join(tmpdir(), "vol-reach-"));
    const read: FreeSpaceReader = (dir) =>
      dir.startsWith(root) ? { freeBytes: 1_000, totalBytes: 10_000 } : null;
    const report = await readVolumeReachability(
      { downloadsDir: join(root, "downloads"), libraryDir: join(root, "library"), incompleteDir: "" },
      read,
    );
    expect(report.ok).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  // statfs answers "is the filesystem registered", not "can this process read it". A dropped SMB session stats
  // fine while every readdir returns EPERM, and the app reported 423 GB free with a healthy banner while no
  // The case that must NOT pause downloads. EPERM means this process may not look, which proves nothing about the
  // share: the GUI app, Finder, or any process with different TCC/POSIX rights can be writing to it happily. There
  // is real evidence for this — a terminal and an agent both got EPERM on a folder another process was using.
  it("does not call a permission denial an outage", async () => {
    const root = mkdtempSync(join(tmpdir(), "vol-probe-denied-"));
    const read: FreeSpaceReader = () => ({ freeBytes: 1_000, totalBytes: 10_000 });
    const report = await readVolumeReachability(
      { downloadsDir: join(root, "downloads"), libraryDir: join(root, "library"), incompleteDir: "" },
      read,
      { probeReadable: true, list: async () => ({ ok: false, failure: "denied" }) },
    );
    // Reachable: the denial is kept as a diagnostic, never as a reason to pause or remount.
    expect(report.ok).toBe(true);
    expect(report.paths.map((p) => p.reachable)).toEqual([true, true]);
    expect(report.denials?.map((entry) => entry.id)).toEqual(["downloads", "library"]);
    rmSync(root, { recursive: true, force: true });
  });

  // The case that IS an outage: the folder is gone or the share answered with an I/O failure.
  it("reports a path unreadable when listing fails for any reason other than permission", async () => {
    const root = mkdtempSync(join(tmpdir(), "vol-probe-"));
    // statfs fails too, as it does for a share that is really gone: nothing can rescue the library through its
    // parent, so both paths are outages.
    const read: FreeSpaceReader = () => null;
    const report = await readVolumeReachability(
      { downloadsDir: join(root, "downloads"), libraryDir: join(root, "library"), incompleteDir: "" },
      read,
      { probeReadable: true, list: async () => ({ ok: false, failure: "unreadable" }) },
    );
    expect(report.ok).toBe(false);
    expect(report.paths.map((p) => p.reachable)).toEqual([false, false]);
    expect(report.denials).toBeUndefined();
    rmSync(root, { recursive: true, force: true });
  });

  // The library folder has not been created yet on a volume that is up: not an outage, and the rule the app has
  // always had, now expressed through the probe as well.
  it("treats a missing library folder on a live volume as reachable", async () => {
    const root = mkdtempSync(join(tmpdir(), "vol-lib-missing-"));
    const read: FreeSpaceReader = () => ({ freeBytes: 1_000, totalBytes: 10_000 });
    const report = await readVolumeReachability(
      { downloadsDir: join(root, "downloads"), libraryDir: join(root, "library"), incompleteDir: "" },
      read,
      {
        probeReadable: true,
        list: async (path) => (path.endsWith("library") ? { ok: false, failure: "unreadable" as const } : { ok: true as const }),
      },
    );
    expect(report.ok).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  // The same probe, on a volume that really is listable: the folder exists and is readable.
  it("reports a path reachable when stat and listing both succeed", async () => {
    const root = mkdtempSync(join(tmpdir(), "vol-probe-ok-"));
    mkdirSync(join(root, "downloads"), { recursive: true });
    const read: FreeSpaceReader = (dir) => ({ freeBytes: 1_000, totalBytes: 10_000 });
    const report = await readVolumeReachability(
      { downloadsDir: join(root, "downloads"), libraryDir: join(root, "library"), incompleteDir: "" },
      read,
      { probeReadable: true },
    );
    expect(report.ok).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("reports unreachable paths on GET /api/disk-space", async () => {
    const unreachable: FreeSpaceReader = () => null;
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const app = buildApp(db, {
      config: {
        host: "127.0.0.1",
        port: 0,
        dbPath: ":memory:",
        batchSize: 25,
        searchConcurrency: 2,
        searchTimeoutMs: 1000,
        slskd: null,
        downloadsDir: "/Volumes/missing/dl",
        incompleteDir: "",
        libraryDir: "/Volumes/missing/lib",
        discogs: null,
      } satisfies AppConfig,
      telemetry: createMemoryTelemetry(),
      freeSpace: unreachable,
    });
    await app.ready();
    const response = await app.inject({ method: "GET", url: "/api/disk-space" });
    const body = response.json() as { pathsReachable: boolean; pathOutageMessage: string | null };
    expect(body.pathsReachable).toBe(false);
    expect(body.pathOutageMessage).toContain("Paused:");
    await app.close();
    db.close();
  });

  it("blocks queues when the downloads folder cannot be read", async () => {
    const read: FreeSpaceReader = () => null;
    await expect(
      requireReachableVolumes({ downloadsDir: "/Volumes/missing/dl", libraryDir: "/Volumes/missing/lib" }, read),
    ).rejects.toThrow(DownloadError);
  });
});

describe("reconcile while paths offline", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "vol-outage-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir, { recursive: true });
    mkdirSync(libraryDir, { recursive: true });
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    db.exec(`
      INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, in_collection)
      VALUES (1, 'X', 'Artist', 'Artist', 'Album', 'downloading', '2026-01-01', '2026-01-01', 1);
      INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at, finished_at)
      VALUES (1, 1, 's1', 'q', 'completed', '2026-01-01', '2026-01-01');
      INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength)
      VALUES (1, 1, 1, 'peer', 'f', 1, 100, 'flac', 1, 'album');
      INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension)
      VALUES (10, 1, 'batch/track.flac', 100, 'flac');
    `);
  });

  beforeEach(() => {
    resetMissingFileDebounceForTests();
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const deps = () =>
    ({
      db,
      downloadsDir,
      libraryDir,
      client: null as never,
      telemetry: null as never,
      clock: null as never,
    }) as const;

  it("skips reconcile on poll while paths are offline", async () => {
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, staging_dir, updated_at) VALUES (1, 1, 10, 'completed', 'release-1/missing', '2026-01-01')",
    ).run();
    const telemetry = createMemoryTelemetry();
    await pollDownloads({ ...deps(), client: { getBatch: async () => ({ transfers: [] }) } as never, telemetry }, { pathsOffline: true });
    expect((db.prepare("SELECT state FROM downloads WHERE id = 1").get() as { state: string }).state).toBe(
      DOWNLOAD_STATE.completed,
    );

    const start = Date.now();
    const poll = () => pollDownloads({ ...deps(), client: { getBatch: async () => ({ transfers: [] }) } as never, telemetry });
    // Online again, but the file is still inside its grace period.
    setMissingFileClockForTests(() => start + 5_000);
    await poll();
    expect((db.prepare("SELECT state FROM downloads WHERE id = 1").get() as { state: string }).state).toBe(
      DOWNLOAD_STATE.completed,
    );

    setMissingFileClockForTests(() => start + 200_000);
    await poll();
    expect((db.prepare("SELECT state FROM downloads WHERE id = 1").get() as { state: string }).state).toBe(
      DOWNLOAD_STATE.failed,
    );
  });

  it("waits out the grace period before failing a completed row whose file is briefly invisible", async () => {
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, staging_dir, updated_at) VALUES (1, 1, 10, 'completed', 'release-1/missing', '2026-01-01')",
    ).run();
    const state = () =>
      (db.prepare("SELECT state FROM downloads WHERE id = 1").get() as { state: string }).state;
    const start = Date.now();
    const at = (offset: number) => setMissingFileClockForTests(() => start + offset);

    // A network volume can lag slskd's "finished" by tens of seconds (macOS caches the SMB miss).
    for (const offset of [0, 10_000, 60_000, 119_000]) {
      at(offset);
      expect(reconcileCompletedCopies(deps(), 1)).toBe(0);
      expect(state()).toBe(DOWNLOAD_STATE.completed);
    }

    // Past the grace period the absence is real.
    at(121_000);
    expect(reconcileCompletedCopies(deps(), 1)).toBe(1);
    expect(state()).toBe(DOWNLOAD_STATE.failed);
  });

  it("restores phantom disk failures after remount when staging exists again", async () => {
    const batch = "release-1/batch";
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, staging_dir, error_message, updated_at) VALUES (1, 1, 10, 'failed', ?, 'Downloaded file not found on disk. Retry.', '2026-01-01')",
    ).run(batch);
    const folder = join(downloadsDir, batch);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "track.flac"), "audio");

    const touched = restoreFalseDiskFailures(deps());
    expect(touched).toEqual([1]);
    expect((db.prepare("SELECT state FROM downloads WHERE id = 1").get() as { state: string }).state).toBe(
      DOWNLOAD_STATE.completed,
    );
    expect((db.prepare("SELECT status FROM releases WHERE release_id = 1").get() as { status: string }).status).toBe(
      RELEASE_STATUS.downloading,
    );
  });
});
