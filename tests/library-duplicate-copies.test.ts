import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { reconcileCompletedCopies } from "../src/downloads/reconcile-completed.ts";
import { finalizeRelease } from "../src/library/finalize-release.ts";
import { libraryStemOf, looseTrackKeyOf } from "../src/search/track-key.ts";

// The library was filling with " (2)", " (3)", " (4)" copies of the same tracks: a release downloaded again found
// its own files, could not tell them from another track's, and filed a second copy every time. These tests pin the
// rule — the same track, once — for the three ways it was broken.

const ARTIST = "Gil Scott-Heron";
const ALBUM = "Free Will";

const insertRelease = (db: DatabaseSync, releaseId: number, folder: string | null): void => {
  db.prepare(
    `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at,
       library_path, in_collection)
     VALUES (?, 'CAT', ?, ?, ?, 'downloaded', '2026-01-01', '2026-01-01', ?, 1)`,
  ).run(releaseId, ARTIST, ARTIST, ALBUM, folder);
};

const insertCandidate = (db: DatabaseSync, candidateId: number, releaseId: number, peer: string): void => {
  db.prepare(
    `INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at, finished_at)
     VALUES (?, ?, ?, 'q', 'completed', '2026-01-01', '2026-01-01')`,
  ).run(candidateId, releaseId, `s-${candidateId}`);
  db.prepare(
    `INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes,
       quality_tier, score, match_strength)
     VALUES (?, ?, ?, ?, 'dir', 1, 100, 'flac', 1, 'album')`,
  ).run(candidateId, candidateId, releaseId, peer);
};

describe("libraryStemOf", () => {
  it("reads a copy marker, a number style and a mix note as the same track", async () => {
    const base = libraryStemOf("01 - Free Will.flac", ARTIST);
    expect(libraryStemOf("01 - Free Will (3).flac", ARTIST)).toBe(base);
    expect(libraryStemOf("1-01 - Free Will.flac", ARTIST)).toBe(base);
    // A different mix is a different track.
    expect(libraryStemOf("Free Will (Extended Mix).mp3", ARTIST)).not.toBe(base);
    // A track number read as a title is not one.
    expect(looseTrackKeyOf("1-01 Listen.mp3", "Leon Lowman")).toBe("listen");
  });

  it("strips the copy marker before the note, so a named take still pairs with its copy", async () => {
    // The real pair that survived a cleanup: the marker sits after the note, so it has to come off first and the
    // note after, or "alt take 1" never equals "alt take".
    const plain = libraryStemOf("13 - Free Will (Alt Take 1).flac", ARTIST);
    expect(libraryStemOf("13 - Free Will (Alt Take 1) (2).flac", ARTIST)).toBe(plain);
    // And the named take is still not the base track.
    expect(plain).not.toBe(libraryStemOf("13 - Free Will.flac", ARTIST));
  });
});

describe("finalizeRelease does not add a second copy of a track", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;
  let nextDownloadId: number;
  let nextCandidateFileId: number;
  // The size every staged file reports, as a peer states it. 1000, so a real one-byte staging file never passes
  // the "same bytes" check by accident.
  const BYTES = 1000;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "finalize-test-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir, { recursive: true });
    mkdirSync(libraryDir, { recursive: true });
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    insertRelease(db, 1, null);
    nextDownloadId = 1;
    nextCandidateFileId = 100;
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const deps = () => ({ db, downloadsDir, libraryDir, client: null as never, telemetry: null as never, clock: null as never });

  // One completed download of a remote file, staged under its own batch folder, as a queue leaves it.
  const stage = (batch: string, remoteFilename: string, bytes = BYTES): void => {
    const candidateId = 1000 + nextDownloadId;
    insertCandidate(db, candidateId, 1, `peer-${batch}`);
    const candidateFileId = nextCandidateFileId;
    nextCandidateFileId += 1;
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension) VALUES (?, ?, ?, ?, 'flac')",
    ).run(candidateFileId, candidateId, remoteFilename, bytes);
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, staging_dir, updated_at) VALUES (?, 1, ?, 'completed', ?, '2026-01-01')",
    ).run(nextDownloadId, candidateFileId, `release-1/${batch}`);
    const folder = join(downloadsDir, "release-1", batch);
    mkdirSync(folder, { recursive: true });
    // The peer's declared size on disk, so the "same bytes" check sees the same audio, as a real transfer does.
    writeFileSync(join(folder, remoteFilename.split(/[\\/]/).pop() ?? remoteFilename), Buffer.alloc(bytes, 1));
    nextDownloadId += 1;
  };

  // What a real filed file looks like: the bytes the peer said it had.
  const fileInLibrary = (name: string, bytes = BYTES): void => {
    writeFileSync(join(libraryDir, `${ARTIST} - ${ALBUM}`, name), Buffer.alloc(bytes, 1));
  };

  const trackNames = (): string[] => readdirSync(join(libraryDir, `${ARTIST} - ${ALBUM}`)).sort();

  it("files a track once when the same download is retried three times", async () => {
    stage("a", "01 - Free Will.flac");
    expect(await finalizeRelease(deps(), 1)).toMatchObject({ moved: 1, reused: 0, covered: 0 });
    // Each later attempt is its own completed download of the same file: the first finalize cleared the row.
    stage("b", "01 - Free Will.flac");
    expect(await finalizeRelease(deps(), 1)).toMatchObject({ moved: 0, reused: 1 });
    stage("c", "01 - Free Will.flac");
    expect(await finalizeRelease(deps(), 1)).toMatchObject({ moved: 0, reused: 1 });

    expect(trackNames()).toEqual(["01 - Free Will.flac"]);
  });

  it("keeps one file when a later attempt files it under another name", async () => {
    stage("a", "01 - Free Will.flac");
    await finalizeRelease(deps(), 1);
    // Another peer names the same track differently, and even carries a copy marker of its own.
    stage("b", "01 Free Will (2).flac");
    expect(await finalizeRelease(deps(), 1)).toMatchObject({ moved: 0, reused: 1 });

    expect(trackNames()).toEqual(["01 - Free Will.flac"]);
    // The staged copy is gone, not left behind in the downloads folder.
    expect(existsSync(join(downloadsDir, "release-1", "b", "01 Free Will (2).flac"))).toBe(false);
  });

  it("writes one file for two rows of the same track in one finalize", async () => {
    // A hedge and a failover can both be completed for one track.
    stage("a", "01 - Free Will.flac");
    stage("b", "01 - Free Will (2).flac");
    expect(await finalizeRelease(deps(), 1)).toMatchObject({ moved: 1, covered: 1 });

    expect(trackNames()).toEqual(["01 - Free Will.flac"]);
  });

  it("keeps a second format of the same track", async () => {
    stage("a", "01 - Free Will.flac", BYTES);
    await finalizeRelease(deps(), 1);

    // Same track in another format: a different track key, so the user keeps both formats.
    stage("c", "01 - Free Will.mp3", BYTES * 3);
    expect(await finalizeRelease(deps(), 1)).toMatchObject({ moved: 1 });

    expect(trackNames()).toEqual(["01 - Free Will.flac", "01 - Free Will.mp3"]);
  });

  it("reuses the file for the same name even when the bytes differ, because tagging changes the bytes", async () => {
    stage("a", "01 - Free Will.flac", BYTES);
    await finalizeRelease(deps(), 1);

    // This app rewrites files after download (tags, embedded cover), so a re-download's declared size no longer
    // matches what is on disk. Treating that as "a different track" is what produced the " (2)" copies.
    stage("b", "01 - Free Will.flac", BYTES * 2);
    expect(await finalizeRelease(deps(), 1)).toMatchObject({ moved: 0, reused: 1 });

    expect(trackNames()).toEqual(["01 - Free Will.flac"]);
  });

  it("files a second source beside the first copy without overwriting it", async () => {
    stage("a", "01 - Free Will.flac", BYTES);
    await finalizeRelease(deps(), 1);

    // The user asked for another source of a release already in the library: its copies get numbered names.
    stage("b", "01 - Free Will.flac", BYTES * 2);
    db.prepare("UPDATE releases SET adding_second_source = 1 WHERE release_id = 1").run();
    expect(await finalizeRelease(deps(), 1)).toMatchObject({ moved: 1, reused: 0, covered: 0 });

    // The numbered name is new, so it is moved into, not mistaken for a copy of the plain one.
    expect(trackNames()).toEqual(["01 - Free Will (2).flac", "01 - Free Will.flac"]);
    const first = readFileSync(join(libraryDir, `${ARTIST} - ${ALBUM}`, "01 - Free Will.flac"));
    expect(first.equals(Buffer.alloc(BYTES, 1))).toBe(true);
    // The flag is one batch's, not the release's.
    expect((db.prepare("SELECT adding_second_source AS f FROM releases WHERE release_id = 1").get() as { f: number }).f).toBe(0);
  });
});

describe("reconcileCompletedCopies sees a filed track under another name", () => {
  let tmp: string;
  let downloadsDir: string;
  let libraryDir: string;
  let db: DatabaseSync;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "reconcile-twin-test-"));
    downloadsDir = join(tmp, "downloads");
    libraryDir = join(tmp, "library");
    mkdirSync(downloadsDir, { recursive: true });
    mkdirSync(libraryDir, { recursive: true });
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    const album = join(libraryDir, `${ARTIST} - ${ALBUM}`);
    mkdirSync(album, { recursive: true });
    insertRelease(db, 1, album);
    writeFileSync(join(album, "01 - Free Will.flac"), "audio");
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run(join(album, "01 - Free Will.flac"));
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const deps = () => ({ db, downloadsDir, libraryDir, client: null as never, telemetry: null as never, clock: null as never });

  const completedRow = (id: number, remoteFilename: string, size: number): void => {
    insertCandidate(db, 500 + id, 1, `peer-${id}`);
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension) VALUES (?, ?, ?, ?, 'flac')",
    ).run(900 + id, 500 + id, remoteFilename, size);
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, staging_dir, updated_at) VALUES (?, 1, ?, 'completed', ?, '2026-01-01')",
    ).run(id, 900 + id, `release-1/${id}`);
  };

  it("supersedes a copy whose file name differs from the one already filed", async () => {
    completedRow(1, "dir/a/01 - Free Will.flac", 1000);
    completedRow(2, "dir/b/01 Free Will (2).flac", 1000);

    const changed = await reconcileCompletedCopies(deps(), 1);

    expect(changed).toBeGreaterThan(0);
    expect((db.prepare("SELECT state FROM downloads WHERE id = 2").get() as { state: string }).state).toBe("superseded");
  });
});
