import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { cleanupLibrary } from "../src/library/cleanup.ts";

const insertRelease = (db: DatabaseSync, releaseId: number, libraryPath: string | null): void => {
  db.prepare(
    `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, library_path)
     VALUES (?, 'CAT', 'Kraftwerk', 'Kraftwerk', 'Radioactivity', 'downloaded', '2026-01-01', '2026-01-01', ?)`,
  ).run(releaseId, libraryPath);
};

describe("library cleanup", () => {
  let tmp: string;
  let libraryDir: string;
  let db: DatabaseSync;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "cleanup-test-"));
    libraryDir = join(tmp, "library");
    mkdirSync(libraryDir);
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
  });

  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("previews without touching the disk", () => {
    const suffixed = join(libraryDir, "Kraftwerk - Radioactivity [42]");
    mkdirSync(suffixed);
    writeFileSync(join(suffixed, "01  Track www.site.com.flac"), "x");
    insertRelease(db, 42, suffixed);

    const report = cleanupLibrary(db, libraryDir);

    expect(report.dryRun).toBe(true);
    expect(report.merged).toHaveLength(1);
    expect(report.renamed).toHaveLength(1);
    expect(readdirSync(libraryDir)).toEqual(["Kraftwerk - Radioactivity [42]"]);
  });

  it("merges a suffixed folder into the plain one, drops a same-size twin, and repoints the rows", () => {
    const plain = join(libraryDir, "Kraftwerk - Radioactivity");
    const suffixed = join(libraryDir, "Kraftwerk - Radioactivity [42]");
    mkdirSync(plain);
    mkdirSync(suffixed);
    writeFileSync(join(plain, "01 Track.flac"), "same");
    writeFileSync(join(suffixed, "01 Track.flac"), "same");
    writeFileSync(join(suffixed, "02  Extra www.site.com.flac"), "other");
    insertRelease(db, 42, suffixed);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(join(suffixed, "01 Track.flac"));

    const report = cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.dryRun).toBe(false);
    expect(report.merged).toEqual([{ releaseId: 42, from: suffixed, to: plain, moved: 1, removed: 1 }]);
    expect(readdirSync(libraryDir)).toEqual(["Kraftwerk - Radioactivity"]);
    expect(readdirSync(plain).sort()).toEqual(["01 Track.flac", "02 Extra.flac"]);
    expect(
      (db.prepare("SELECT library_path AS path FROM releases WHERE release_id = 42").get() as { path: string }).path,
    ).toBe(plain);
    expect(
      (db.prepare("SELECT path FROM library_files WHERE release_id = 42").get() as { path: string }).path,
    ).toBe(join(plain, "01 Track.flac"));
  });

  it("leaves a suffixed folder alone when another release owns the plain name", () => {
    const plain = join(libraryDir, "Kraftwerk - Radioactivity");
    const suffixed = join(libraryDir, "Kraftwerk - Radioactivity [42]");
    mkdirSync(plain);
    mkdirSync(suffixed);
    insertRelease(db, 7, plain);
    insertRelease(db, 42, suffixed);

    const report = cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.merged).toEqual([]);
    expect(readdirSync(libraryDir).sort()).toEqual(["Kraftwerk - Radioactivity", "Kraftwerk - Radioactivity [42]"]);
  });

  it("reports untracked folders and dangling rows without touching either", () => {
    mkdirSync(join(libraryDir, "Some Hand-Made Folder"));
    insertRelease(db, 42, join(libraryDir, "Kraftwerk - Gone"));

    const report = cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.untracked).toEqual(["Some Hand-Made Folder"]);
    expect(report.dangling).toEqual([{ releaseId: 42, path: join(libraryDir, "Kraftwerk - Gone") }]);
    expect(readdirSync(libraryDir)).toEqual(["Some Hand-Made Folder"]);
  });

  // A network volume (SMB) can refuse a rename with EPERM partway through a run. The files renamed before the
  // refusal are already on disk, so the index has to move with them or it names paths that no longer exist.
  it("records the renames that landed when a later folder is refused", () => {
    const clean = join(libraryDir, "Kraftwerk - Radioactivity");
    const refused = join(libraryDir, "Kraftwerk - Trans Europe Express");
    mkdirSync(clean);
    mkdirSync(refused);
    const dirtied = join(clean, "01  Track www.site.com.flac");
    writeFileSync(dirtied, "a");
    writeFileSync(join(refused, "02  Other www.site.com.flac"), "b");
    insertRelease(db, 42, clean);
    insertRelease(db, 43, refused);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(dirtied);

    // A directory the process cannot write to refuses every rename inside it, the way a locked share does.
    chmodSync(refused, 0o555);
    try {
      expect(() => cleanupLibrary(db, libraryDir, { apply: true })).toThrow(/EACCES|EPERM/);
    } finally {
      chmodSync(refused, 0o755);
    }

    const stored = (db.prepare("SELECT path FROM library_files").all() as { path: string }[]).map((row) => row.path);
    // The row that renamed before the refusal now names the file that is really on disk.
    expect(stored).toEqual([join(clean, "01 Track.flac")]);
    expect(existsSync(join(clean, "01 Track.flac"))).toBe(true);
  });
});
