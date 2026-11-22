import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema, DOWNLOAD_STATE, RELEASE_STATUS } from "../src/db/schema.ts";
import { resetMissingFileDebounceForTests, setMissingFileClockForTests } from "../src/downloads/missing-file-debounce.ts";
import {
  coverCompletedRows,
  reconcileCompletedCopies,
  rowSourceReady,
} from "../src/downloads/reconcile-completed.ts";
import { settleRelease } from "../src/downloads/settle-release.ts";
import { looseTrackKeyOf } from "../src/search/track-key.ts";

describe("looseTrackKeyOf", () => {
  it("treats different track-number styles as the same track", async () => {
    const artist = "Henry Franklin";
    expect(looseTrackKeyOf("folder/01-01 Blue Lights.flac", artist)).toBe(
      looseTrackKeyOf("folder/01 - Blue Lights.flac", artist),
    );
  });
});

describe("reconcileCompletedCopies", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;

  beforeEach(() => {
    resetMissingFileDebounceForTests();
    tmp = mkdtempSync(join(tmpdir(), "reconcile-test-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir, { recursive: true });
    mkdirSync(libraryDir, { recursive: true });
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    db.exec(`
      INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, in_collection)
      VALUES (1, 'BJ', 'Henry Franklin', 'Henry Franklin', 'The Skipper At Home', 'failed', '2026-01-01', '2026-01-01', 1);
      INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at, finished_at)
      VALUES (1, 1, 'search-1', 'test', 'completed', '2026-01-01', '2026-01-01');
      INSERT INTO candidates (
        id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier,
        score, match_strength
      )
      VALUES (1, 1, 1, 'peer-a', 'folder', 2, 200, 'flac', 1, 'album'),
             (2, 1, 1, 'peer-b', 'folder', 2, 200, 'flac', 0.9, 'album');
      INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension)
      VALUES (10, 1, 'batch/01-01 Blue Lights.flac', 100, 'flac'),
             (11, 1, 'batch/01-02 What Was.flac', 100, 'flac'),
             (20, 2, 'other/01 - Blue Lights.flac', 100, 'flac'),
             (21, 2, 'other/02 - What Was.flac', 100, 'flac');
    `);
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const deps = () => ({ db, downloadsDir, libraryDir, client: null as never, telemetry: null as never, clock: null as never });

  const insertDownload = (
    id: number,
    fileId: number,
    stagingDir: string,
    state: string,
  ): void => {
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, staging_dir, updated_at) VALUES (?, 1, ?, ?, ?, '2026-01-01')",
    ).run(id, fileId, state, stagingDir);
  };

  const stageFile = (stagingDir: string, remoteName: string): void => {
    const folder = join(downloadsDir, stagingDir);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, remoteName.split("/").pop() ?? remoteName), "audio");
  };

  it("supersedes a phantom copy when another completed row still has the file on disk", async () => {
    const goodBatch = "release-1/good";
    const ghostBatch = "release-1/ghost";
    stageFile(goodBatch, "01-01 Blue Lights.flac");
    stageFile(goodBatch, "01-02 What Was.flac");
    insertDownload(1, 10, goodBatch, DOWNLOAD_STATE.completed);
    insertDownload(2, 11, goodBatch, DOWNLOAD_STATE.completed);
    insertDownload(3, 20, ghostBatch, DOWNLOAD_STATE.completed);
    insertDownload(4, 21, ghostBatch, DOWNLOAD_STATE.completed);

    const changed = await reconcileCompletedCopies(deps(), 1);
    expect(changed).toBeGreaterThan(0);
    expect((db.prepare("SELECT state FROM downloads WHERE id = 3").get() as { state: string }).state).toBe(
      DOWNLOAD_STATE.superseded,
    );
    db.prepare("UPDATE releases SET status = ?, failure_reason = NULL WHERE release_id = 1").run(RELEASE_STATUS.failed);
    await settleRelease(deps(), 1);
    expect((db.prepare("SELECT status FROM releases WHERE release_id = 1").get() as { status: string }).status).toBe(
      RELEASE_STATUS.downloaded,
    );
    expect(existsSync(join(libraryDir, "Henry Franklin - The Skipper At Home", "01-01 Blue Lights.flac"))).toBe(true);
  });

  it("settles when tracks are already filed under library_files but local_path is stale", async () => {
    const album = join(libraryDir, "Henry Franklin - The Skipper At Home");
    mkdirSync(album, { recursive: true });
    const filed = join(album, "01-01 Blue Lights.flac");
    writeFileSync(filed, "audio");
    insertDownload(1, 10, "release-1/gone", DOWNLOAD_STATE.completed);
    db.prepare("UPDATE downloads SET local_path = ? WHERE id = 1").run("/stale/Soulseek Downloads/library/wrong.flac");
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run(filed);
    db.prepare("UPDATE releases SET library_path = ?, status = ?, failure_reason = ? WHERE release_id = 1").run(
      album,
      RELEASE_STATUS.failed,
      "library_move",
    );

    await settleRelease(deps(), 1);

    expect((db.prepare("SELECT status FROM releases WHERE release_id = 1").get() as { status: string }).status).toBe(
      RELEASE_STATUS.downloaded,
    );
    expect((db.prepare("SELECT local_path FROM downloads WHERE id = 1").get() as { local_path: string }).local_path).toBe(
      filed,
    );
  });

  it("marks missing files as failed once the grace period has passed", async () => {
    insertDownload(1, 10, "release-1/missing", DOWNLOAD_STATE.completed);
    const start = Date.now();
    // A network volume can report a file as absent for up to MISSING_FILE_GRACE_MS after slskd says it finished.
    setMissingFileClockForTests(() => start);
    expect(await reconcileCompletedCopies(deps(), 1)).toBe(0);
    expect(
      (db.prepare("SELECT state FROM downloads WHERE id = 1").get() as { state: string }).state,
    ).toBe(DOWNLOAD_STATE.completed);

    setMissingFileClockForTests(() => start + 200_000);
    await reconcileCompletedCopies(deps(), 1);
    const row = db.prepare("SELECT state, error_message FROM downloads WHERE id = 1").get() as {
      state: string;
      error_message: string;
    };
    expect(row.state).toBe(DOWNLOAD_STATE.failed);
    expect(row.error_message).toContain("not found on disk");
  });

  it("treats a library_files basename as ready without requiring the path to exist on disk", async () => {
    insertDownload(1, 10, "release-1/gone", DOWNLOAD_STATE.completed);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run(
      "/Volumes/offline/library/Album/01-01 Blue Lights.flac",
    );
    expect(
      rowSourceReady(deps(), 1, {
        staging_dir: "release-1/gone",
        local_path: null,
        remote_filename: "batch/01-01 Blue Lights.flac",
        size: 100,
      }),
    ).toBe(true);
  });

  it("skips already-downloaded releases in the poll-time cover pass", async () => {
    const goodBatch = "release-1/good";
    const ghostBatch = "release-1/ghost";
    stageFile(goodBatch, "01-01 Blue Lights.flac");
    insertDownload(1, 10, goodBatch, DOWNLOAD_STATE.completed);
    insertDownload(2, 20, ghostBatch, DOWNLOAD_STATE.completed);

    db.prepare("UPDATE releases SET status = ? WHERE release_id = 1").run(RELEASE_STATUS.downloaded);
    expect(coverCompletedRows(deps())).toEqual([]);
    expect((db.prepare("SELECT state FROM downloads WHERE id = 2").get() as { state: string }).state).toBe(
      DOWNLOAD_STATE.completed,
    );

    db.prepare("UPDATE releases SET status = ? WHERE release_id = 1").run(RELEASE_STATUS.failed);
    expect(coverCompletedRows(deps())).toEqual([1]);
    expect((db.prepare("SELECT state FROM downloads WHERE id = 2").get() as { state: string }).state).toBe(
      DOWNLOAD_STATE.superseded,
    );
  });
});
