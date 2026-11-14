import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { ensureCoverArt, fillMissingCovers, readCoverProgress } from "../src/library/cover-art.ts";

// A 1x1 JPEG, which is all ffmpeg needs to write a picture stream.
const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgy" +
    "PC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
  "base64",
);

// The binary the app ships, taken from the same package: this suite needs no system ffmpeg. ffmpeg-static
// downloads the build for the platform npm is installed on, and names it "ffmpeg.exe" on Windows.
const FFMPEG = join(
  import.meta.dirname,
  "..",
  "node_modules",
  "ffmpeg-static",
  process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
);

const makeAudio = (path: string): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  execFileSync(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-metadata", "title=T", "-c:a", "flac", path]);
};

// Mapping the picture stream into a null sink succeeds for a file carrying one and fails for audio-only.
const pictureOf = (path: string): boolean => {
  try {
    execFileSync(FFMPEG, ["-v", "error", "-i", path, "-map", "0:v", "-c", "copy", "-f", "null", "-"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

const fakeFetch = (missing: string[] = []) =>
  (async (url: string) =>
    missing.includes(url)
      ? new Response("", { status: 404 })
      : new Response(JPEG, { headers: { "content-type": "image/jpeg" } })) as unknown as typeof fetch;

const insertRelease = (db: DatabaseSync, releaseId: number, folder: string | null, coverUrl: string | null): void => {
  db.prepare(
    `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at,
       library_path, cover_url, thumb_url)
     VALUES (?, 'CAT', 'Kraftwerk', 'Kraftwerk', 'Radioactivity', 'downloaded', '2026-01-01', '2026-01-01', ?, ?, NULL)`,
  ).run(releaseId, folder, coverUrl);
};

describe("cover art", () => {
  let tmp: string;
  let db: DatabaseSync;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "cover-test-"));
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("puts the Discogs image inside every flac and leaves no jpeg behind", async () => {
    const folder = join(tmp, "Kraftwerk - Radioactivity");
    const first = join(folder, "01 - T1.flac");
    const second = join(folder, "02 - T2.flac");
    makeAudio(first);
    makeAudio(second);
    insertRelease(db, 42, folder, "https://i.discogs.com/cover.jpg");

    expect(await ensureCoverArt(db, 42, fakeFetch())).toBe(true);
    expect(pictureOf(first)).toBe(true);
    expect(pictureOf(second)).toBe(true);
    expect(readdirSync(folder).sort()).toEqual(["01 - T1.flac", "02 - T2.flac"]);
  });

  it("moves a cover.jpg an older pass wrote into the audio, then deletes it", async () => {
    const folder = join(tmp, "Kraftwerk - Radioactivity");
    const track = join(folder, "01 - T1.flac");
    makeAudio(track);
    writeFileSync(join(folder, "cover.jpg"), JPEG);
    insertRelease(db, 7, folder, null);

    expect(await ensureCoverArt(db, 7, fakeFetch())).toBe(true);
    expect(pictureOf(track)).toBe(true);
    expect(existsSync(join(folder, "cover.jpg"))).toBe(false);
  });

  it("does not stack a second picture on a second pass", async () => {
    const folder = join(tmp, "Kraftwerk - Radioactivity");
    makeAudio(join(folder, "01 - T1.flac"));
    insertRelease(db, 42, folder, "https://i.discogs.com/cover.jpg");
    await ensureCoverArt(db, 42, fakeFetch());

    // Nothing left to do, so the second call reports false and the file is untouched.
    expect(await ensureCoverArt(db, 42, fakeFetch())).toBe(false);
  });

  it("writes a cover.jpg beside audio that cannot hold a picture", async () => {
    const folder = join(tmp, "Wav only");
    mkdirSync(folder);
    execFileSync(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "pcm_s16le", join(folder, "01.wav")]);
    insertRelease(db, 9, folder, "https://i.discogs.com/cover.jpg");

    expect(await ensureCoverArt(db, 9, fakeFetch())).toBe(true);
    expect(readFileSync(join(folder, "cover.jpg"))).toEqual(JPEG);
    expect(readdirSync(folder).sort()).toEqual(["01.wav", "cover.jpg"]);
  });

  it("leaves an image already beside a folder it cannot fill alone", async () => {
    const folder = join(tmp, "Wav only");
    mkdirSync(folder);
    execFileSync(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "pcm_s16le", join(folder, "01.wav")]);
    writeFileSync(join(folder, "cover.jpg"), "mine");
    insertRelease(db, 9, folder, "https://i.discogs.com/cover.jpg");

    expect(await ensureCoverArt(db, 9, fakeFetch())).toBe(false);
    expect(readFileSync(join(folder, "cover.jpg"), "utf8")).toBe("mine");
  });

  it("writes cover.jpg beside the tracks when one file refuses the art", async () => {
    const folder = join(tmp, "Partly corrupt");
    const good = join(folder, "01.flac");
    makeAudio(good);
    // A download that came down as garbage: unreadable, so it can never carry a picture.
    writeFileSync(join(folder, "02.flac"), Buffer.from([0x24, 0x1a, 0x9c, 0x92, 0x00, 0x01]));
    // A half-written temp from a pass that was killed is not a track either, and must not be embedded.
    writeFileSync(join(folder, "03.flac.cover-tmp.flac"), Buffer.from([0x00]));
    insertRelease(db, 11, folder, "https://i.discogs.com/cover.jpg");

    expect(await ensureCoverArt(db, 11, fakeFetch())).toBe(true);
    expect(pictureOf(good)).toBe(true);
    // The garbage track cannot hold it, so the folder keeps a visible image instead of losing the cover.
    expect(existsSync(join(folder, "cover.jpg"))).toBe(true);
  });

  it("finds the folder of a release that never recorded one, by Artist - Title", async () => {
    const folder = join(tmp, "Kraftwerk - Radioactivity");
    const track = join(folder, "01 - T1.flac");
    makeAudio(track);
    // A row from an older download: files on disk, no library_path.
    insertRelease(db, 21, null, "https://i.discogs.com/cover.jpg");

    expect(await fillMissingCovers(db, { fetchImpl: fakeFetch(), libraryDir: tmp })).toEqual({
      embedded: 1,
      written: 0,
      skipped: 0,
      failed: 0,
    });
    expect(pictureOf(track)).toBe(true);
  });

  it("leaves a folder another release already recorded alone", async () => {
    // Two releases with the same artist and title: one records the plain folder, the other never recorded one.
    // The guess would land on the same directory, which is owned — so the second is skipped, not filled.
    const folder = join(tmp, "Kraftwerk - Radioactivity");
    const track = join(folder, "01 - T1.flac");
    makeAudio(track);
    insertRelease(db, 21, folder, "https://i.discogs.com/cover.jpg");
    insertRelease(db, 1, null, "https://i.discogs.com/other.jpg");

    // Release 1 is visited first and must not touch 21's folder. 21 still gets its own cover.
    const summary = await fillMissingCovers(db, { fetchImpl: fakeFetch(), libraryDir: tmp });
    expect(summary).toEqual({ embedded: 1, written: 0, skipped: 1, failed: 0 });
    expect(pictureOf(track)).toBe(true);
  });

  it("counts folders as it goes, and reports not running once it ends", async () => {
    for (const releaseId of [1, 2]) {
      const folder = join(tmp, `Folder ${releaseId}`);
      makeAudio(join(folder, "01.flac"));
      insertRelease(db, releaseId, folder, `https://i.discogs.com/${releaseId}.jpg`);
    }
    // A release with no cover URL and no image on disk: the one folder that cannot be filled.
    const empty = join(tmp, "Folder 3");
    makeAudio(join(empty, "01.flac"));
    insertRelease(db, 3, empty, null);

    const seen: number[] = [];
    const watchingFetch = (async (url: string) => {
      seen.push(readCoverProgress().done);
      return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
    }) as unknown as typeof fetch;

    // The counts are read while the pass runs, so they must be live rather than filled in at the end. The exact
    // values are not asserted: folders are scanned in parallel, so by the time a fetch happens a sibling folder may
    // already be counted. What matters is that both fetches saw the pass still in progress.
    expect(await fillMissingCovers(db, { fetchImpl: watchingFetch })).toEqual({ embedded: 2, written: 0, skipped: 0, failed: 1 });
    expect(seen.length).toBe(2);
    expect(seen.every((done) => done < 3)).toBe(true);
    expect(readCoverProgress()).toEqual({ running: false, done: 3, total: 3, embedded: 2, written: 0, skipped: 0, failed: 1 });
  });

  it("does not probe the same unchanged file twice across passes", async () => {
    const folder = join(tmp, "Folder 1");
    const track = join(folder, "01.flac");
    makeAudio(track);
    insertRelease(db, 1, folder, "https://i.discogs.com/1.jpg");

    await fillMissingCovers(db, { fetchImpl: fakeFetch(), libraryDir: tmp });
    expect(pictureOf(track)).toBe(true);
    const stamped = db.prepare("SELECT size, mtime_ms AS mtimeMs, has_art AS hasArt FROM file_art_cache WHERE path = ?").get(track) as
      | { size: number; mtimeMs: number; hasArt: number }
      | undefined;
    // The answer is stored against the file as the embed left it, not as it was before.
    expect(stamped?.hasArt).toBe(1);

    // A second pass finds the art already there from the cache. Corrupting the file proves the cache was consulted:
    // if it probed afresh, this would now report a missing picture.
    writeFileSync(track, "not audio at all");
    await fillMissingCovers(db, { fetchImpl: fakeFetch(), libraryDir: tmp });
    expect(pictureOf(track)).toBe(false);
  });

  it("probes again once the file changes, so a lost cover is not remembered", async () => {
    const folder = join(tmp, "Folder 2");
    const track = join(folder, "01.flac");
    makeAudio(track);
    insertRelease(db, 2, folder, "https://i.discogs.com/2.jpg");

    await fillMissingCovers(db, { fetchImpl: fakeFetch(), libraryDir: tmp });
    expect(pictureOf(track)).toBe(true);

    // A rewrite (retagging, a re-download) moves the mtime, which must invalidate the cached answer.
    makeAudio(track);
    expect(pictureOf(track)).toBe(false);
    const again = await fillMissingCovers(db, { fetchImpl: fakeFetch(), libraryDir: tmp });
    expect(again.embedded).toBe(1);
    expect(pictureOf(track)).toBe(true);
  });
});
