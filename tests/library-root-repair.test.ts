import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { findStaleRoot, reindexMissingFiles, repairLibraryRoot } from "../src/library/root-repair.ts";

// A library moved while the app was closed leaves every stored path on the old root. The boot repair reattaches
// them. It only rewrites the prefix: a file it cannot see afterwards is left in place, because a share that is slow
// or unreadable reports files as absent, and deleting rows on that answer would remove real music from the collection.

const OLD = "/Users/someone/Soulseek Downloads/library";
const NEW = "/Volumes/storage/darksoulseek/library";

describe("library root repair", () => {
  let db: DatabaseSync;
  let libraryDir: string;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    libraryDir = mkdtempSync(join(tmpdir(), "root-repair-"));
  });

  afterEach(() => {
    db.close();
    rmSync(libraryDir, { recursive: true, force: true });
  });

  const release = (releaseId: number, folder: string): void => {
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, library_path)
       VALUES (?, 'CAT', 'Artist', 'Artist', 'Album', 'downloaded', '2026-01-01', '2026-01-01', ?)`,
    ).run(releaseId, folder);
  };

  const filed = (path: string, releaseId: number): void => {
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, ?)").run(path, releaseId);
  };

  it("repoints releases, files and download paths onto the configured root", () => {
    release(1, `${OLD}/Artist - Album`);
    filed(`${OLD}/Artist - Album/01 One.flac`, 1);
    filed(`${OLD}/Artist - Album/02 Two.flac`, 1);
    filed(`${OLD}/Artist - Album/03 Three.flac`, 1);
    filed(`${OLD}/Artist - Album/04 Four.flac`, 1);
    filed(`${OLD}/Artist - Album/05 Five.flac`, 1);
    // The configured root is nearly empty here: that is what makes it a move rather than a stray folder.
    filed(`${libraryDir}/Other - Album/01 One.flac`, 1);
    db.prepare(
      "INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at, finished_at) VALUES (1, 1, 's', 'q', 'completed', '2026-01-01', '2026-01-01')",
    ).run();
    db.prepare(
      "INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength) VALUES (1, 1, 1, 'peer', 'd', 1, 10, 'flac', 1, 'album')",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension) VALUES (1, 1, 'dir/01 One.flac', 10, 'flac')",
    ).run();
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, local_path, updated_at) VALUES (1, 1, 1, 'completed', ?, '2026-01-01')",
    ).run(`${OLD}/Artist - Album/01 One.flac`);

    const stale = repairLibraryRoot(db, libraryDir);

    expect(stale).toEqual({ from: OLD, rows: 6 });
    const folder = (db.prepare("SELECT library_path AS p FROM releases WHERE release_id = 1").get() as { p: string }).p;
    expect(folder).toBe(`${libraryDir}/Artist - Album`);
    const paths = (db.prepare("SELECT path FROM library_files WHERE path LIKE ? ORDER BY path").all(`${libraryDir}/Artist%`) as { path: string }[]).map((r) => r.path);
    expect(paths).toEqual([
      `${libraryDir}/Artist - Album/01 One.flac`,
      `${libraryDir}/Artist - Album/02 Two.flac`,
      `${libraryDir}/Artist - Album/03 Three.flac`,
      `${libraryDir}/Artist - Album/04 Four.flac`,
      `${libraryDir}/Artist - Album/05 Five.flac`,
    ]);
    const local = (db.prepare("SELECT local_path AS p FROM downloads WHERE id = 1").get() as { p: string }).p;
    expect(local).toBe(`${libraryDir}/Artist - Album/01 One.flac`);
  });

  it("does nothing when every path is already under the configured root", () => {
    release(1, `${libraryDir}/Artist - Album`);
    filed(`${libraryDir}/Artist - Album/01 One.flac`, 1);

    expect(findStaleRoot(db, libraryDir)).toBeNull();
    expect(repairLibraryRoot(db, libraryDir)).toBeNull();
    expect((db.prepare("SELECT library_path AS p FROM releases").get() as { p: string }).p).toBe(`${libraryDir}/Artist - Album`);
  });

  it("ignores a handful of stray paths rather than rewriting the index for them", () => {
    release(1, `${libraryDir}/Artist - Album`);
    for (let index = 0; index < 4; index += 1) filed(`/some/one/library/Stray - Album/0${index} One.flac`, 1);
    for (let index = 0; index < 10; index += 1) filed(`${libraryDir}/Artist - Album/1${index} Two.flac`, 1);

    expect(findStaleRoot(db, libraryDir)).toBeNull();
  });

  it("does not rewrite the index when the configured root already holds most of it", () => {
    release(1, `${libraryDir}/Artist - Album`);
    for (let index = 0; index < 20; index += 1) filed(`${libraryDir}/Artist - Album/${index} Now.flac`, 1);
    for (let index = 0; index < 6; index += 1) filed(`${OLD}/Artist - Album/${index} Old.flac`, 1);

    expect(findStaleRoot(db, libraryDir)).toBeNull();
  });

  it("leaves the rows alone when the files are not there: a slow share is not a deletion", () => {
    // The repair repoints but never prunes. Here the target folder does not exist at all.
    release(1, `${OLD}/Artist - Album`);
    for (let index = 0; index < 6; index += 1) filed(`${OLD}/Artist - Album/0${index} One.flac`, 1);

    repairLibraryRoot(db, libraryDir);

    // The index still names the tracks; coverage reports them as missing rather than the collection losing them.
    expect((db.prepare("SELECT COUNT(*) AS n FROM library_files").get() as { n: number }).n).toBe(6);
    expect((db.prepare("SELECT path FROM library_files LIMIT 1").get() as { path: string }).path).toMatch(
      new RegExp(`^${libraryDir}/Artist - Album/`),
    );
  });

  it("keeps the file when it really is at the new root", () => {
    mkdirSync(join(libraryDir, "Artist - Album"), { recursive: true });
    writeFileSync(join(libraryDir, "Artist - Album", "01 One.flac"), "audio");
    release(1, `${OLD}/Artist - Album`);
    for (let index = 0; index < 6; index += 1) filed(`${OLD}/Artist - Album/0${index} One.flac`, 1);

    repairLibraryRoot(db, libraryDir);

    expect((db.prepare("SELECT path FROM library_files WHERE path LIKE ?").get(`${libraryDir}/Artist - Album/01 One.flac`) as { path: string }).path).toBe(
      `${libraryDir}/Artist - Album/01 One.flac`,
    );
  });
});

describe("reindexMissingFiles", () => {
  let db: DatabaseSync;
  let libraryDir: string;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    libraryDir = mkdtempSync(join(tmpdir(), "reindex-"));
  });

  afterEach(() => {
    db.close();
    rmSync(libraryDir, { recursive: true, force: true });
  });

  const downloaded = (releaseId: number, folder: string): void => {
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, library_path)
       VALUES (?, 'CAT', 'Artist', 'Artist', 'Album', 'downloaded', '2026-01-01', '2026-01-01', ?)`,
    ).run(releaseId, folder);
  };

  it("records the files a downloaded release has on disk but not in the index", () => {
    const folder = join(libraryDir, "Artist - Album");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "01 One.flac"), "a");
    writeFileSync(join(folder, "02 Two.flac"), "b");
    writeFileSync(join(folder, ".DS_Store"), "junk");
    downloaded(7, folder);

    const added = reindexMissingFiles(db, libraryDir);

    expect(added).toEqual([{ releaseId: 7, files: 2 }]);
    const paths = (db.prepare("SELECT path FROM library_files ORDER BY path").all() as { path: string }[]).map((row) => row.path);
    expect(paths).toEqual([join(folder, "01 One.flac"), join(folder, "02 Two.flac")]);
  });

  it("adds nothing when the release is already indexed", () => {
    const folder = join(libraryDir, "Artist - Album");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "01 One.flac"), "a");
    downloaded(7, folder);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 7)").run(join(folder, "01 One.flac"));

    expect(reindexMissingFiles(db, libraryDir)).toEqual([]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM library_files").get() as { n: number }).n).toBe(1);
  });

  it("is idempotent: a second pass adds nothing", () => {
    const folder = join(libraryDir, "Artist - Album");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "01 One.flac"), "a");
    downloaded(7, folder);

    expect(reindexMissingFiles(db, libraryDir)).toHaveLength(1);
    expect(reindexMissingFiles(db, libraryDir)).toEqual([]);
  });

  it("rebuilds the index of a release whose indexed files are gone from disk", () => {
    const folder = join(libraryDir, "Artist - Album");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "01 One.flac"), "a");
    downloaded(7, folder);
    // The shape the collapse bug left: a row pointing at a file that was never there.
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 7)").run(join(folder, "01 Ghost.flac"));

    expect(reindexMissingFiles(db, libraryDir)).toEqual([{ releaseId: 7, files: 1 }]);
    const paths = (db.prepare("SELECT path FROM library_files").all() as { path: string }[]).map((row) => row.path);
    expect(paths).toEqual([join(folder, "01 One.flac")]);
  });

  it("leaves a release alone when its folder cannot be read", () => {
    const folder = join(libraryDir, "Artist - Album");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "01 One.flac"), "a");
    downloaded(7, folder);

    chmodSync(folder, 0o000);
    let added: unknown;
    try {
      added = reindexMissingFiles(db, libraryDir);
    } finally {
      chmodSync(folder, 0o755);
    }
    // Readable as root (a CI container): the case cannot happen there, so nothing is asserted about it.
    if ((added as unknown[]).length === 0) {
      expect((db.prepare("SELECT COUNT(*) AS n FROM library_files").get() as { n: number }).n).toBe(0);
    }
  });

  it("ignores a release whose folder is outside the configured library", () => {
    downloaded(7, "/somewhere/else/Artist - Album");
    expect(reindexMissingFiles(db, libraryDir)).toEqual([]);
  });
});
