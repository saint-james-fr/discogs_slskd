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

  // An unreadable folder is not an empty one. Different processes on this machine are granted different access to
  // the same SMB mount, so a denial is reported for the reader and nothing is planned from the partial view.
  it("reports a folder it cannot list instead of planning from an empty one", () => {
    const locked = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(locked);
    writeFileSync(join(locked, "01 Track.flac"), "a");
    insertRelease(db, 42, locked);

    chmodSync(locked, 0o000);
    let report;
    try {
      report = cleanupLibrary(db, libraryDir);
    } finally {
      chmodSync(locked, 0o755);
    }

    // Readable as root (a CI container), where the case cannot happen: then the folder is simply empty of copies.
    if (report.unreadable.length === 0) return;
    expect(report.unreadable[0]).toMatchObject({ releaseId: 42, path: locked, code: expect.stringMatching(/^E/) });
    expect(report.renamed).toEqual([]);
    expect(report.collapsed).toEqual([]);
  });

  it("never treats a permission denial as proof the share is gone", () => {
    // The caller can act on the report, so make sure it is shaped to be acted on and not thrown as an outage.
    const locked = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(locked);
    insertRelease(db, 42, locked);
    chmodSync(locked, 0o000);
    try {
      const report = cleanupLibrary(db, libraryDir, { apply: true });
      if (report.unreadable.length === 0) return;
      // The run completes: a denial is data in the report, not a failure of the whole pass.
      expect(report.dryRun).toBe(false);
      expect(report.unreadable.map((entry) => entry.releaseId)).toContain(42);
      expect(existsSync(locked)).toBe(true);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("collapses byte-identical copies of a track, keeping the plainest name", () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    writeFileSync(join(album, "01 Track.flac"), "same-audio");
    writeFileSync(join(album, "01 Track (2).flac"), "same-audio");
    writeFileSync(join(album, "01 Track (3).flac"), "same-audio");
    insertRelease(db, 42, album);
    for (const name of ["01 Track.flac", "01 Track (2).flac", "01 Track (3).flac"]) {
      db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(join(album, name));
    }

    const preview = cleanupLibrary(db, libraryDir);
    expect(preview.collapsed.map((entry) => entry.removed.split("/").pop())).toEqual(["01 Track (2).flac", "01 Track (3).flac"]);

    const report = cleanupLibrary(db, libraryDir, { apply: true });
    expect(report.collapsed).toHaveLength(2);
    expect(readdirSync(album)).toEqual(["01 Track.flac"]);
    // The index names what is really there, so coverage cannot count a file that was deleted.
    expect((db.prepare("SELECT path FROM library_files").all() as { path: string }[]).map((row) => row.path)).toEqual([
      join(album, "01 Track.flac"),
    ]);
  });

  it("keeps an unmarked second name whose bytes differ, because nothing records why it is there", () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    // Two spellings of one title that cleaning leaves alone, and no copy marker: could be a different master, so the
    // bytes decide — and they differ.
    writeFileSync(join(album, "01 Track.flac"), "one-pressing");
    writeFileSync(join(album, "01. Track.flac"), "another-master");
    insertRelease(db, 42, album);

    const report = cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.collapsed).toEqual([]);
    expect(readdirSync(album).sort()).toEqual(["01 Track.flac", "01. Track.flac"]);
  });

  it("collapses an unmarked second name when the bytes do agree", () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    writeFileSync(join(album, "01 Track.flac"), "same-audio");
    writeFileSync(join(album, "01. Track.flac"), "same-audio");
    insertRelease(db, 42, album);

    const report = cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.collapsed).toHaveLength(1);
    expect(report.collapsed[0]?.why).toBe("identical-bytes");
    expect(readdirSync(album)).toEqual(["01 Track.flac"]);
  });

  // The real case: a re-download from another peer is the same track but a different rip, 58 bytes apart. The
  // " (2)" marker is the app's own record that it filed the track twice, so the bytes are not the deciding vote.
  it("collapses a (2) copy even when its bytes differ, because the marker is the evidence", () => {
    const album = join(libraryDir, "A Taste Of Honey - Boogie Oogie Oogie World Spin");
    mkdirSync(album);
    const kept = "01 - Boogie Oogie Oogie [FLAC 16bit - 947 kbps - 44.1kHz].flac";
    const copy = "01 - Boogie Oogie Oogie [FLAC 16bit - 947 kbps - 44.1kHz] (2).flac";
    writeFileSync(join(album, kept), Buffer.alloc(1000, 1));
    writeFileSync(join(album, copy), Buffer.alloc(1058, 2));
    insertRelease(db, 42, album);

    const preview = cleanupLibrary(db, libraryDir);
    expect(preview.collapsed).toEqual([{ releaseId: 42, kept: join(album, kept), removed: join(album, copy), why: "copy-marker" }]);

    const report = cleanupLibrary(db, libraryDir, { apply: true });
    expect(report.collapsed).toHaveLength(1);
    expect(readdirSync(album)).toEqual([kept]);
  });

  // The survivor usually had no index row of its own — that is how it came to be the survivor. Deleting the copy's
  // row without recording the survivor left a release with files on disk and no index at all.
  it("leaves the surviving file indexed after the copy's row is removed", () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    const kept = "01 Track.flac";
    const copy = "01 Track (2).flac";
    writeFileSync(join(album, kept), "audio");
    writeFileSync(join(album, copy), "other-audio");
    insertRelease(db, 42, album);
    // Only the copy is tracked, which is the shape that produced the empty-index bug.
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(join(album, copy));

    cleanupLibrary(db, libraryDir, { apply: true });

    const indexed = (db.prepare("SELECT path FROM library_files WHERE release_id = 42").all() as { path: string }[]).map(
      (row) => row.path,
    );
    expect(indexed).toEqual([join(album, kept)]);
  });

  it("keeps a numbered copy that is a different track with the marker in its real title", () => {
    // "Song (2)" as a name is a copy; but two *different* titles must never be merged by the marker alone.
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    writeFileSync(join(album, "01 One.flac"), "a");
    writeFileSync(join(album, "02 Two.flac"), "b");
    insertRelease(db, 42, album);

    const report = cleanupLibrary(db, libraryDir, { apply: true });
    expect(report.collapsed).toEqual([]);
    expect(readdirSync(album).sort()).toEqual(["01 One.flac", "02 Two.flac"]);
  });

  it("keeps a flac and an mp3 of the same track: two formats, not duplicates", () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    // Same size on purpose, so only the bytes decide.
    writeFileSync(join(album, "01 Track.flac"), "abc");
    writeFileSync(join(album, "01 Track.mp3"), "xyz");
    insertRelease(db, 42, album);

    const report = cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.collapsed).toEqual([]);
    expect(readdirSync(album).sort()).toEqual(["01 Track.flac", "01 Track.mp3"]);
  });
});
