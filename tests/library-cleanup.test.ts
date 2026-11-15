import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { cleanupLibrary } from "../src/library/cleanup.ts";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync), readFileSync: vi.fn(fs.readFileSync) };
});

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

  it("previews without touching the disk", async () => {
    const suffixed = join(libraryDir, "Kraftwerk - Radioactivity [42]");
    mkdirSync(suffixed);
    writeFileSync(join(suffixed, "01  Track www.site.com.flac"), "x");
    insertRelease(db, 42, suffixed);

    const report = await cleanupLibrary(db, libraryDir);

    expect(report.dryRun).toBe(true);
    expect(report.merged).toHaveLength(1);
    expect(report.renamed).toHaveLength(1);
    expect(readdirSync(libraryDir)).toEqual(["Kraftwerk - Radioactivity [42]"]);
  });

  it("merges a suffixed folder into the plain one, drops a same-size twin, and repoints the rows", async () => {
    const plain = join(libraryDir, "Kraftwerk - Radioactivity");
    const suffixed = join(libraryDir, "Kraftwerk - Radioactivity [42]");
    mkdirSync(plain);
    mkdirSync(suffixed);
    writeFileSync(join(plain, "01 Track.flac"), "same");
    writeFileSync(join(suffixed, "01 Track.flac"), "same");
    writeFileSync(join(suffixed, "02  Extra www.site.com.flac"), "other");
    insertRelease(db, 42, suffixed);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(join(suffixed, "01 Track.flac"));

    const report = await cleanupLibrary(db, libraryDir, { apply: true });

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

  it("leaves a suffixed folder alone when another release owns the plain name", async () => {
    const plain = join(libraryDir, "Kraftwerk - Radioactivity");
    const suffixed = join(libraryDir, "Kraftwerk - Radioactivity [42]");
    mkdirSync(plain);
    mkdirSync(suffixed);
    insertRelease(db, 7, plain);
    insertRelease(db, 42, suffixed);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.merged).toEqual([]);
    expect(readdirSync(libraryDir).sort()).toEqual(["Kraftwerk - Radioactivity", "Kraftwerk - Radioactivity [42]"]);
  });

  it("reports untracked folders and dangling rows without touching either", async () => {
    mkdirSync(join(libraryDir, "Some Hand-Made Folder"));
    insertRelease(db, 42, join(libraryDir, "Kraftwerk - Gone"));

    const report = await cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.untracked).toEqual(["Some Hand-Made Folder"]);
    expect(report.dangling).toEqual([{ releaseId: 42, path: join(libraryDir, "Kraftwerk - Gone") }]);
    expect(readdirSync(libraryDir)).toEqual(["Some Hand-Made Folder"]);
  });

  // A network volume (SMB) can refuse a rename with EPERM partway through a run. The files renamed before the
  // refusal are already on disk, so the index has to move with them or it names paths that no longer exist.
  it("records the renames that landed when a later folder is refused", async () => {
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
      await expect(cleanupLibrary(db, libraryDir, { apply: true })).rejects.toThrow(/EACCES|EPERM/);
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
  it("reports a folder it cannot list instead of planning from an empty one", async () => {
    const locked = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(locked);
    writeFileSync(join(locked, "01 Track.flac"), "a");
    insertRelease(db, 42, locked);

    chmodSync(locked, 0o000);
    let report;
    try {
      report = await cleanupLibrary(db, libraryDir);
    } finally {
      chmodSync(locked, 0o755);
    }

    // Readable as root (a CI container), where the case cannot happen: then the folder is simply empty of copies.
    if (report.unreadable.length === 0) return;
    expect(report.unreadable[0]).toMatchObject({ releaseId: 42, path: locked, code: expect.stringMatching(/^E/) });
    expect(report.renamed).toEqual([]);
    expect(report.collapsed).toEqual([]);
  });

  it("never treats a permission denial as proof the share is gone", async () => {
    // The caller can act on the report, so make sure it is shaped to be acted on and not thrown as an outage.
    const locked = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(locked);
    insertRelease(db, 42, locked);
    chmodSync(locked, 0o000);
    try {
      const report = await cleanupLibrary(db, libraryDir, { apply: true });
      if (report.unreadable.length === 0) return;
      // The run completes: a denial is data in the report, not a failure of the whole pass.
      expect(report.dryRun).toBe(false);
      expect(report.unreadable.map((entry) => entry.releaseId)).toContain(42);
      expect(existsSync(locked)).toBe(true);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("collapses byte-identical copies of a track, keeping the plainest name", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    writeFileSync(join(album, "01 Track.flac"), "same-audio");
    writeFileSync(join(album, "01 Track (2).flac"), "same-audio");
    writeFileSync(join(album, "01 Track (3).flac"), "same-audio");
    insertRelease(db, 42, album);
    for (const name of ["01 Track.flac", "01 Track (2).flac", "01 Track (3).flac"]) {
      db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(join(album, name));
    }

    const preview = await cleanupLibrary(db, libraryDir);
    expect(preview.collapsed.map((entry) => entry.removed.split("/").pop())).toEqual(["01 Track (2).flac", "01 Track (3).flac"]);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });
    expect(report.collapsed).toHaveLength(2);
    expect(readdirSync(album)).toEqual(["01 Track.flac"]);
    // The index names what is really there, so coverage cannot count a file that was deleted.
    expect((db.prepare("SELECT path FROM library_files").all() as { path: string }[]).map((row) => row.path)).toEqual([
      join(album, "01 Track.flac"),
    ]);
  });

  it("keeps an unmarked second name whose bytes differ, because nothing records why it is there", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    // Two spellings of one title that cleaning leaves alone, and no copy marker: could be a different master, so the
    // bytes decide — and they differ.
    writeFileSync(join(album, "01 Track.flac"), "one-pressing");
    writeFileSync(join(album, "01. Track.flac"), "another-master");
    insertRelease(db, 42, album);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.collapsed).toEqual([]);
    expect(readdirSync(album).sort()).toEqual(["01 Track.flac", "01. Track.flac"]);
  });

  it("collapses an unmarked second name when the bytes do agree", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    writeFileSync(join(album, "01 Track.flac"), "same-audio");
    writeFileSync(join(album, "01. Track.flac"), "same-audio");
    insertRelease(db, 42, album);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.collapsed).toHaveLength(1);
    expect(report.collapsed[0]?.why).toBe("identical-bytes");
    expect(readdirSync(album)).toEqual(["01 Track.flac"]);
  });

  // The real case: a re-download from another peer is the same track but a different rip, 58 bytes apart. The
  // " (2)" marker is the app's own record that it filed the track twice, so the bytes are not the deciding vote.
  it("collapses a (2) copy even when its bytes differ, because the marker is the evidence", async () => {
    const album = join(libraryDir, "A Taste Of Honey - Boogie Oogie Oogie World Spin");
    mkdirSync(album);
    const kept = "01 - Boogie Oogie Oogie [FLAC 16bit - 947 kbps - 44.1kHz].flac";
    const copy = "01 - Boogie Oogie Oogie [FLAC 16bit - 947 kbps - 44.1kHz] (2).flac";
    writeFileSync(join(album, kept), Buffer.alloc(1000, 1));
    writeFileSync(join(album, copy), Buffer.alloc(1058, 2));
    insertRelease(db, 42, album);

    const preview = await cleanupLibrary(db, libraryDir);
    expect(preview.collapsed).toEqual([{ releaseId: 42, kept: join(album, kept), removed: join(album, copy), why: "copy-marker" }]);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });
    expect(report.collapsed).toHaveLength(1);
    expect(readdirSync(album)).toEqual([kept]);
  });

  // The survivor usually had no index row of its own — that is how it came to be the survivor. Deleting the copy's
  // row without recording the survivor left a release with files on disk and no index at all.
  it("leaves the surviving file indexed after the copy's row is removed", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    const kept = "01 Track.flac";
    const copy = "01 Track (2).flac";
    writeFileSync(join(album, kept), "audio");
    writeFileSync(join(album, copy), "other-audio");
    insertRelease(db, 42, album);
    // Only the copy is tracked, which is the shape that produced the empty-index bug.
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(join(album, copy));

    await cleanupLibrary(db, libraryDir, { apply: true });

    const indexed = (db.prepare("SELECT path FROM library_files WHERE release_id = 42").all() as { path: string }[]).map(
      (row) => row.path,
    );
    expect(indexed).toEqual([join(album, kept)]);
  });

  it("keeps a numbered copy that is a different track with the marker in its real title", async () => {
    // "Song (2)" as a name is a copy; but two *different* titles must never be merged by the marker alone.
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    writeFileSync(join(album, "01 One.flac"), "a");
    writeFileSync(join(album, "02 Two.flac"), "b");
    insertRelease(db, 42, album);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });
    expect(report.collapsed).toEqual([]);
    expect(readdirSync(album).sort()).toEqual(["01 One.flac", "02 Two.flac"]);
  });

  it("deletes a lossy copy when the folder already holds the track losslessly", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    writeFileSync(join(album, "01 Track.flac"), "lossless-audio");
    writeFileSync(join(album, "01 Track.mp3"), "lossy-audio");
    insertRelease(db, 42, album);

    const preview = await cleanupLibrary(db, libraryDir);
    expect(preview.collapsed).toEqual([
      { releaseId: 42, kept: join(album, "01 Track.flac"), removed: join(album, "01 Track.mp3"), why: "lossy-copy" },
    ]);

    await cleanupLibrary(db, libraryDir, { apply: true });
    expect(readdirSync(album)).toEqual(["01 Track.flac"]);
  });

  it("keeps a lossy file when it is the only copy of that track", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    // No lossless sibling, so there is nothing better to keep.
    writeFileSync(join(album, "01 Track.mp3"), "lossy-audio");
    writeFileSync(join(album, "02 Other.mp3"), "other");
    insertRelease(db, 42, album);

    await cleanupLibrary(db, libraryDir, { apply: true });
    expect(readdirSync(album).sort()).toEqual(["01 Track.mp3", "02 Other.mp3"]);
  });

  it("never deletes a lossless file in favour of a lossy one", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    // Same track, and the lossless name is the longer/less plain one: it must still survive.
    writeFileSync(join(album, "01 Track.mp3"), "lossy-audio");
    writeFileSync(join(album, "01 - Track.flac"), "lossless-audio");
    insertRelease(db, 42, album);

    await cleanupLibrary(db, libraryDir, { apply: true });
    expect(readdirSync(album)).toEqual(["01 - Track.flac"]);
  });

  // The Echoes Of Italy shape: the whole album twice, once as "01 - Title.flac" and once as "01-artist-title-dh.flac".
  // The titles genuinely differ, so no per-track rule can pair them. The count can: 11 indexed, 22 on disk.
  it("reports a folder holding far more files than the index knows, and deletes none of them", async () => {
    const album = join(libraryDir, "Don Carlos - Echoes Of Italy (Vol. 2)");
    mkdirSync(album);
    const clean = ["01 - Everything (Paradise Mix).flac", "02 Got To Live Together (Club Mix).m4a", "03 Music Sensations.m4a"];
    const djRip = [
      "01-montego bay-everything (paradise mix)-dh.flac",
      "02-atelier-got to live together (club mix)-dh.flac",
      "03-golem-music sensations-dh.flac",
    ];
    for (const name of [...clean, ...djRip]) writeFileSync(join(album, name), "audio");
    insertRelease(db, 42, album);
    for (const name of clean) db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(join(album, name));

    const report = await cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.extraCopies).toHaveLength(1);
    expect(report.extraCopies[0]).toMatchObject({ releaseId: 42, indexed: 3, onDisk: 6, untracked: 3 });
    // Reported, never acted on: both sets stay.
    expect(report.collapsed).toEqual([]);
    expect(readdirSync(album)).toHaveLength(6);
  });

  it("does not flag a folder that is merely a few files ahead of the index", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    insertRelease(db, 42, album);
    for (let index = 0; index < 10; index += 1) {
      writeFileSync(join(album, `${index} Track.flac`), "audio");
      db.prepare("INSERT OR IGNORE INTO library_files (path, release_id) VALUES (?, 42)").run(join(album, `${index} Track.flac`));
    }
    // One stray file (a note, a cover) is not a second copy of the album.
    writeFileSync(join(album, "notes.txt"), "mine");

    expect((await cleanupLibrary(db, libraryDir)).extraCopies).toEqual([]);
  });

  // The Neon Phusion shape: the same track twice in one folder, both lossless, one name repeating the artist. Sizes
  // within 0.1% (a re-encode), bytes different, so neither the marker nor the identical-bytes rule catches it.
  it("collapses two lossless rips of one track whose sizes agree to within a percent", async () => {
    const album = join(libraryDir, "Kraftwerk - The Future");
    mkdirSync(album);
    // The helper's release artist is Kraftwerk, so the redundant prefix is that.
    const short = "01 - Intro.flac";
    const prefixed = "01 - Kraftwerk - Intro.flac";
    writeFileSync(join(album, short), Buffer.alloc(8_339_559, 1));
    writeFileSync(join(album, prefixed), Buffer.alloc(8_346_356, 2));
    insertRelease(db, 42, album);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.collapsed).toHaveLength(1);
    expect(report.collapsed[0]?.why).toBe("rerip");
    // The plainest name survives: no redundant artist prefix.
    expect(report.collapsed[0]?.kept).toBe(join(album, short));
    expect(readdirSync(album)).toEqual([short]);
  });

  it("keeps two lossless files whose lengths differ much, as they are different audio", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    // 10% apart: a different master or edit, not the same audio encoded twice.
    writeFileSync(join(album, "01 Track.flac"), Buffer.alloc(10_000, 1));
    writeFileSync(join(album, "01  Track.flac"), Buffer.alloc(11_000, 2));
    insertRelease(db, 42, album);

    expect((await cleanupLibrary(db, libraryDir, { apply: true })).collapsed).toEqual([]);
    expect(readdirSync(album)).toHaveLength(2);
  });

  it("keeps a different length in another lossless format rather than treating it as a rerip", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    writeFileSync(join(album, "01 Track.flac"), Buffer.alloc(10_000, 1));
    writeFileSync(join(album, "01 - Track.wav"), Buffer.alloc(10_000, 2));
    insertRelease(db, 42, album);

    // Same size, different format: only the identical-bytes rule may act, and these differ.
    expect((await cleanupLibrary(db, libraryDir, { apply: true })).collapsed).toEqual([]);
    expect(readdirSync(album)).toHaveLength(2);
  });

  it("leaves rerips alone when only the evidence-backed rules are allowed", async () => {    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    // A rerip pair (sizes 0.08% apart) and a marked copy, in one folder.
    writeFileSync(join(album, "01 Intro.flac"), Buffer.alloc(8_339_559, 1));
    writeFileSync(join(album, "01 - Kraftwerk - Intro.flac"), Buffer.alloc(8_346_356, 2));
    writeFileSync(join(album, "02 Song.flac"), "audio");
    writeFileSync(join(album, "02 Song (2).flac"), "audio-2");
    insertRelease(db, 42, album);

    const all = await cleanupLibrary(db, libraryDir);
    expect(all.collapsed.map((entry) => entry.why).sort()).toEqual(["copy-marker", "rerip"]);

    const safe = await cleanupLibrary(db, libraryDir, { reasons: ["copy-marker", "identical-bytes", "lossy-copy"] });
    expect(safe.collapsed.map((entry) => entry.why)).toEqual(["copy-marker"]);
  });

  // A real FLAC header: "fLaC", a STREAMINFO block, then the packed sample rate and total samples. Only the bytes
  // the duration reader looks at matter, so the audio itself is padding.
  const flacHeader = (seconds: number, sampleRate = 44100): Buffer => {
    const buf = Buffer.alloc(42, 0);
    buf.write("fLaC", 0, "ascii");
    buf[4] = 0; // last block, type 0 (STREAMINFO)
    buf[7] = 34; // length of STREAMINFO
    const totalSamples = Math.round(seconds * sampleRate);
    const at = 18;
    buf[at] = (sampleRate >> 12) & 0xff;
    buf[at + 1] = (sampleRate >> 4) & 0xff;
    buf[at + 2] = ((sampleRate & 0x0f) << 4) | 0x0a; // + channels-1 = 1 (stereo)
    buf[at + 3] = (totalSamples / 2 ** 32) & 0x0f;
    buf[at + 4] = (totalSamples >> 24) & 0xff;
    buf[at + 5] = (totalSamples >> 16) & 0xff;
    buf[at + 6] = (totalSamples >> 8) & 0xff;
    buf[at + 7] = totalSamples & 0xff;
    return buf;
  };

  it("reads each duration once per folder, including unreadable headers, rather than once per pair", async () => {
    const album = join(libraryDir, "Distinct tracks");
    mkdirSync(album);
    const count = 20;
    for (let index = 0; index < count; index += 1) {
      writeFileSync(join(album, `${index + 1} Song ${index}.flac`), flacHeader(100 + index * 10));
    }
    writeFileSync(join(album, "99 Broken.flac"), "not a flac");
    insertRelease(db, 42, album);
    vi.mocked(openSync).mockClear();

    expect((await cleanupLibrary(db, libraryDir)).collapsed).toEqual([]);
    expect(openSync).toHaveBeenCalledTimes(count + 1);
  });

  it("does not read audio bytes or headers for copy-marked pairs, even when applying", async () => {
    const album = join(libraryDir, "Marked copies");
    mkdirSync(album);
    writeFileSync(join(album, "01 Track.flac"), flacHeader(100));
    writeFileSync(join(album, "01 Track (2).flac"), flacHeader(100));
    insertRelease(db, 42, album);
    vi.mocked(readFileSync).mockClear();
    vi.mocked(openSync).mockClear();

    const report = await cleanupLibrary(db, libraryDir, { apply: true });
    expect(report.collapsed).toHaveLength(1);
    expect(report.collapsed[0]?.why).toBe("copy-marker");
    expect(readFileSync).not.toHaveBeenCalled();
    expect(openSync).not.toHaveBeenCalled();
  });

  it("reports scoped scan progress before applying and rechecks durations after planning", async () => {
    const album = join(libraryDir, "Changing recordings");
    mkdirSync(album);
    const kept = join(album, "01 Track.flac");
    const candidate = join(album, "01 - Track.flac");
    writeFileSync(kept, flacHeader(100));
    writeFileSync(candidate, Buffer.concat([flacHeader(100), Buffer.alloc(100)]));
    insertRelease(db, 42, album);
    insertRelease(db, 43, join(libraryDir, "Not selected"));
    const progress = vi.fn((folder: string | null) => {
      if (folder === null) writeFileSync(candidate, flacHeader(200));
    });

    const report = await cleanupLibrary(db, libraryDir, { apply: true, folders: [album], onProgress: progress });

    expect(progress.mock.calls).toEqual([[album, 0, 1], [null, 1, 1]]);
    expect(report.collapsed).toEqual([]);
    expect(existsSync(candidate)).toBe(true);
  });

  it("does not reuse duration metadata from an earlier cleanup run", async () => {
    const album = join(libraryDir, "Changing durations");
    mkdirSync(album);
    writeFileSync(join(album, "01 Track.flac"), flacHeader(100));
    const candidate = join(album, "01 - Track.flac");
    writeFileSync(candidate, Buffer.concat([flacHeader(100), Buffer.alloc(100)]));
    insertRelease(db, 42, album);

    expect((await cleanupLibrary(db, libraryDir)).collapsed).toHaveLength(1);
    writeFileSync(candidate, flacHeader(200));
    expect((await cleanupLibrary(db, libraryDir)).collapsed).toEqual([]);
  });

  it("collapses two FLACs of one track that differ in size but have the same duration", async () => {
    const album = join(libraryDir, "Rude Jude - Heart To Heart");
    mkdirSync(album);
    // 271.19 s both, but 27 MB vs 57 MB: two bitrates of one recording, which the size rule cannot see.
    writeFileSync(join(album, "01 Rude Jude - Just a Little Fun.flac"), Buffer.concat([flacHeader(271.19), Buffer.alloc(27_000_000)]));
    writeFileSync(join(album, "1. Rude Jude - Just A Little Fun.flac"), Buffer.concat([flacHeader(271.19), Buffer.alloc(57_000_000)]));
    insertRelease(db, 42, album);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.collapsed).toHaveLength(1);
    expect(report.collapsed[0]?.why).toBe("same-length");
    expect(readdirSync(album)).toEqual(["01 Rude Jude - Just a Little Fun.flac"]);
  });

  it("keeps two FLACs whose durations differ, as they are different recordings", async () => {
    const album = join(libraryDir, "Rude Jude - Heart To Heart");
    mkdirSync(album);
    // A different take: 12 seconds longer. No signal should fire, so both stay.
    writeFileSync(join(album, "01 Track.flac"), Buffer.concat([flacHeader(271.19), Buffer.alloc(1000)]));
    writeFileSync(join(album, "01  Track.flac"), Buffer.concat([flacHeader(283.5), Buffer.alloc(1000)]));
    insertRelease(db, 42, album);

    expect((await cleanupLibrary(db, libraryDir, { apply: true })).collapsed).toEqual([]);
    expect(readdirSync(album)).toHaveLength(2);
  });

  // A minimal MP4: one moov box holding one mvhd (version 0, timescale 1000). Only what the reader walks.
  const m4aHeader = (seconds: number): Buffer => {
    const mvhd = Buffer.alloc(8 + 20, 0);
    mvhd.writeUInt32BE(mvhd.length, 0);
    mvhd.write("mvhd", 4, "ascii");
    mvhd.writeUInt32BE(1000, 8 + 12);
    mvhd.writeUInt32BE(Math.round(seconds * 1000), 8 + 16);
    const moov = Buffer.alloc(8 + mvhd.length, 0);
    moov.writeUInt32BE(moov.length, 0);
    moov.write("moov", 4, "ascii");
    mvhd.copy(moov, 8);
    return moov;
  };

  it("collapses an M4A beside a FLAC of the same track number and duration, keeping the FLAC", async () => {
    const album = join(libraryDir, "Don Carlos - Echoes Of Italy (Vol. 2)");
    mkdirSync(album);
    writeFileSync(join(album, "02 Got To Live Together (Club Mix).m4a"), Buffer.concat([m4aHeader(300), Buffer.alloc(1000)]));
    writeFileSync(join(album, "02-atelier-got to live together (club mix)-dh.flac"), Buffer.concat([flacHeader(300), Buffer.alloc(2000)]));
    insertRelease(db, 42, album);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });

    expect(report.collapsed).toHaveLength(1);
    expect(report.collapsed[0]?.kept.endsWith(".flac")).toBe(true);
    expect(readdirSync(album)).toHaveLength(1);
    expect(readdirSync(album)[0]?.endsWith(".flac")).toBe(true);
  });

  it("keeps an M4A and a FLAC at the same duration but different track numbers", async () => {
    const album = join(libraryDir, "Don Carlos - Echoes Of Italy (Vol. 2)");
    mkdirSync(album);
    writeFileSync(join(album, "02 Got To Live Together (Club Mix).m4a"), Buffer.concat([m4aHeader(300), Buffer.alloc(1000)]));
    writeFileSync(join(album, "03-golem-music sensations-dh.flac"), Buffer.concat([flacHeader(300), Buffer.alloc(2000)]));
    insertRelease(db, 42, album);

    expect((await cleanupLibrary(db, libraryDir, { apply: true })).collapsed).toEqual([]);
    expect(readdirSync(album)).toHaveLength(2);
  });

  it("reads durations from real files without decoding them", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    // Not a FLAC at all: the reader must decline rather than guess, so nothing pairs.
    writeFileSync(join(album, "01 Track.flac"), Buffer.from("not-a-flac-at-all"));
    writeFileSync(join(album, "01 - Track.flac"), Buffer.from("also-not-a-flac"));
    insertRelease(db, 42, album);

    expect((await cleanupLibrary(db, libraryDir, { apply: true })).collapsed).toEqual([]);
  });

  // The index has to describe what is on disk after the run: the removed file's rows go, the survivor's stay, and
  // downloads point at a file that exists. Each of these was wrong at some point today.
  it("leaves the database describing what is really on disk", async () => {
    const album = join(libraryDir, "Kraftwerk - Radioactivity");
    mkdirSync(album);
    const kept = join(album, "01 Track.flac");
    const gone = join(album, "01 Track (2).flac");
    writeFileSync(kept, "audio");
    writeFileSync(gone, "audio-2");
    insertRelease(db, 42, album);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(kept);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 42)").run(gone);
    db.prepare(
      "INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at, finished_at) VALUES (1, 42, 's', 'q', 'completed', '2026-01-01', '2026-01-01')",
    ).run();
    db.prepare(
      "INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength) VALUES (1, 1, 42, 'peer', 'd', 1, 10, 'flac', 1, 'album')",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension) VALUES (1, 1, 'dir/01 Track (2).flac', 10, 'flac')",
    ).run();
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, local_path, updated_at) VALUES (1, 42, 1, 'completed', ?, '2026-01-01')",
    ).run(gone);

    const report = await cleanupLibrary(db, libraryDir, { apply: true });
    expect(report.collapsed).toHaveLength(1);

    // What the index says must equal what is on disk.
    const indexed = (db.prepare("SELECT path FROM library_files WHERE release_id = 42").all() as { path: string }[]).map(
      (row) => row.path,
    );
    const onDisk = readdirSync(album).map((name) => join(album, name));
    expect(indexed.sort()).toEqual(onDisk.sort());
    expect(indexed).toEqual([kept]);
    // The removed file is gone from disk, so nothing may point at it.
    expect(existsSync(gone)).toBe(false);
    // The download row still names a file that exists.
    const localPath = (db.prepare("SELECT local_path AS p FROM downloads WHERE id = 1").get() as { p: string }).p;
    expect(existsSync(localPath)).toBe(true);
  });
});
