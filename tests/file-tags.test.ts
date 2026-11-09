import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadTrack } from "@akabeko/music-metadata-editor";
import { WaveFile } from "wavefile";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { ensureFileTags, fillMissingTags } from "../src/library/file-tags.ts";
import { isTagEmpty } from "../src/library/tag-patch.ts";

const FFMPEG = join(
  import.meta.dirname,
  "..",
  "node_modules",
  "ffmpeg-static",
  process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
);

const makeFlac = (path: string): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  execFileSync(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-c:a", "flac", path]);
};

const makeMp3WithTitle = (path: string, title: string): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  execFileSync(FFMPEG, [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=0.5",
    "-metadata",
    `title=${title}`,
    "-c:a",
    "libmp3lame",
    "-b:a",
    "320k",
    path,
  ]);
};

const makeWav = (path: string): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  execFileSync(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-c:a", "pcm_s16le", path]);
};

const insertRelease = (
  db: DatabaseSync,
  releaseId: number,
  folder: string | null,
  extra: { genres?: string; tracklist?: string } = {},
): void => {
  db.prepare(
    `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at,
       library_path, released_year, genres, label, cover_url)
     VALUES (?, 'CAT-1', 'Kraftwerk', 'Kraftwerk', 'Radioactivity', 'downloaded', '2026-01-01', '2026-01-01', ?, 1975,
       ?, 'Kling Klang', 'https://example.com/c.jpg')`,
  ).run(releaseId, folder, extra.genres ?? '["Electronic"]');
};

describe("file tags", () => {
  let tmp: string;
  let db: DatabaseSync;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "tags-test-"));
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("treats Unknown as empty", () => {
    expect(isTagEmpty("Unknown")).toBe(true);
    expect(isTagEmpty("Real Title")).toBe(false);
  });

  it("fills album tags into blank flac", async () => {
    const folder = join(tmp, "album");
    const track = join(folder, "01 Radioactivity.flac");
    makeFlac(track);
    insertRelease(db, 7, folder);

    expect(await ensureFileTags(db, 7)).toBe(true);
    const tags = (await loadTrack(track)).tag;
    expect(tags.album).toBe("Radioactivity");
    expect(tags.albumArtist).toBe("Kraftwerk");
    expect(tags.genre).toBe("Electronic");
    expect(tags.year).toBe(1975);
    expect(tags.publisher).toBe("Kling Klang");
  });

  it("does not overwrite an existing mp3 title", async () => {
    const folder = join(tmp, "album");
    const track = join(folder, "01.mp3");
    makeMp3WithTitle(track, "Keep Me");
    insertRelease(db, 8, folder);

    await ensureFileTags(db, 8);
    const tags = (await loadTrack(track)).tag;
    expect(tags.title).toBe("Keep Me");
    expect(tags.album).toBe("Radioactivity");
  });

  it("writes RIFF INFO on wav", async () => {
    const folder = join(tmp, "wav-album");
    const track = join(folder, "01.wav");
    makeWav(track);
    insertRelease(db, 9, folder);

    expect(await ensureFileTags(db, 9)).toBe(true);
    const wav = new WaveFile(readFileSync(track));
    expect(wav.getTag("IPRD")).toBe("Radioactivity");
    expect(wav.getTag("IART")).toBe("Kraftwerk");
  });

  it("bulk pass counts tagged releases", async () => {
    if (!existsSync(FFMPEG)) return;
    const folder = join(tmp, "bulk");
    makeFlac(join(folder, "a.flac"));
    insertRelease(db, 10, folder);

    const summary = await fillMissingTags(db, { libraryDir: tmp });
    expect(summary.tagged).toBeGreaterThanOrEqual(1);
  });
});
