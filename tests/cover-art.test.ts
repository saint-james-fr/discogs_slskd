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

const hasFfmpeg = (): boolean => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

const makeAudio = (path: string): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-metadata", "title=T", "-c:a", "flac", path]);
};

// ffprobe prints the codec of the picture stream, or an empty line for a file without one.
const pictureOf = (path: string): string =>
  execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=codec_name", "-of", "csv=p=0", path])
    .toString()
    .trim();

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

describe.skipIf(!hasFfmpeg())("cover art", () => {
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
    expect(pictureOf(first)).toBe("mjpeg");
    expect(pictureOf(second)).toBe("mjpeg");
    expect(readdirSync(folder).sort()).toEqual(["01 - T1.flac", "02 - T2.flac"]);
  });

  it("moves a cover.jpg an older pass wrote into the audio, then deletes it", async () => {
    const folder = join(tmp, "Kraftwerk - Radioactivity");
    const track = join(folder, "01 - T1.flac");
    makeAudio(track);
    writeFileSync(join(folder, "cover.jpg"), JPEG);
    insertRelease(db, 7, folder, null);

    expect(await ensureCoverArt(db, 7, fakeFetch())).toBe(true);
    expect(pictureOf(track)).toBe("mjpeg");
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
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "pcm_s16le", join(folder, "01.wav")]);
    insertRelease(db, 9, folder, "https://i.discogs.com/cover.jpg");

    expect(await ensureCoverArt(db, 9, fakeFetch())).toBe(true);
    expect(readFileSync(join(folder, "cover.jpg"))).toEqual(JPEG);
    expect(readdirSync(folder).sort()).toEqual(["01.wav", "cover.jpg"]);
  });

  it("leaves an image already beside a folder it cannot fill alone", async () => {
    const folder = join(tmp, "Wav only");
    mkdirSync(folder);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "pcm_s16le", join(folder, "01.wav")]);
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
    expect(pictureOf(good)).toBe("mjpeg");
    // The garbage track cannot hold it, so the folder keeps a visible image instead of losing the cover.
    expect(existsSync(join(folder, "cover.jpg"))).toBe(true);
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

    expect(await fillMissingCovers(db, { fetchImpl: watchingFetch })).toEqual({ embedded: 2, written: 0, skipped: 0, failed: 1 });
    expect(seen).toEqual([0, 1]);
    expect(readCoverProgress()).toEqual({ running: false, done: 3, total: 3, embedded: 2, written: 0, skipped: 0, failed: 1 });
  });
});
