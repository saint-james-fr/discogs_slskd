import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { resourcesDir } from "../paths.ts";
import { runPool } from "../batches/batch-runner.ts";
import { audioFilesIn, claimedFolders, folderFor, readFolderEntries, type LibraryReleaseRow } from "./release-folder.ts";

// The cover goes inside the audio file, never beside it: a folder holds only music, and a track copied
// anywhere on its own still shows its album. ffmpeg does that.
const MAX_COVER_BYTES = 20 * 1024 * 1024;

// Releases scanned at once. Per-release work is mostly waiting on the volume, so lanes overlap that wait; the cap
// keeps ffmpeg spawns and SMB readahead from saturating a NAS or the machine running the app.
const COVER_CONCURRENCY = 4;
// Art probes in flight within one album: small files, cheap processes, and the whole cost is the volume read.
const PROBE_CONCURRENCY = 6;

// The binary ships with the app, so nobody is asked to install anything: build-electron copies it to
// <resources>/ffmpeg/, and a dev checkout resolves the same package under node_modules (resourcesDir() is the
// repo root there). A bare name stays as the last resort, for a contributor with their own ffmpeg on PATH.
// ffmpeg-static names every build "ffmpeg", except on Windows where it is "ffmpeg.exe".
const FFMPEG_NAME = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
const FFMPEG_CANDIDATES = [`ffmpeg/${FFMPEG_NAME}`, `node_modules/ffmpeg-static/${FFMPEG_NAME}`];

const ffmpegBinary = (): string => {
  for (const relative of FFMPEG_CANDIDATES) {
    const candidate = join(resourcesDir(), relative);
    if (existsSync(candidate)) return candidate;
  }
  return "ffmpeg";
};

let binary: string | null = null;

const ffmpeg = (): string => {
  binary ??= ffmpegBinary();
  return binary;
};

// The Settings pass is the one place the user is waiting on this, so a binary that will not start is reported
// there instead of showing up as every folder failing for no stated reason.
const assertFfmpeg = async (): Promise<void> => {
  const result = await run(["-version"]);
  if (!result.ok) throw new Error(`Cover art needs the bundled ffmpeg, which did not start: ${ffmpeg()}`);
};

// Containers that hold an attached picture. WAV, AIFF, AAC and Ogg do not, so their files are left alone.
const PICTURE_CONTAINERS: ReadonlySet<string> = new Set([".flac", ".mp3", ".m4a", ".mp4"]);

// Image files a download may have left in the folder. They are removed once the art is inside the audio.
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"]);

// Where the cover goes when a folder's files cannot carry it.
const COVER_FILE = "cover.jpg";

type CoverRow = LibraryReleaseRow & {
  coverUrl: string | null;
  thumbUrl: string | null;
};

// Every release that either sits in a recorded folder or has an image to place. A folder can be on disk from an
// earlier download even when the release is failed or half-found, and its art is just as missing. Such a row has
// no library_path — older versions left it null, and cleanup refuses to guess an owner — so the folder is matched
// by name instead. cover_url is the full-size image, thumb_url the 150px one.
const COVER_ROW_COLUMNS = `release_id AS releaseId, library_path AS folder, artist_normalized AS artist,
    title, cover_url AS coverUrl, thumb_url AS thumbUrl`;
// Only a downloaded release has files to write into. Anything else resolves to no folder and costs a filesystem
// probe to find that out — on a full collection that is most of the rows and most of the pass.
const COVER_ROWS_SQL = `SELECT ${COVER_ROW_COLUMNS}
  FROM releases
  WHERE status = 'downloaded'
    AND (library_path IS NOT NULL OR cover_url IS NOT NULL OR thumb_url IS NOT NULL)`;

export type CoverSummary = {
  // Folders whose audio now carries the art.
  embedded: number;
  // Folders whose files cannot hold a picture, so the cover was written beside them.
  written: number;
  // The art was already there.
  skipped: number;
  failed: number;
};

// The Settings pass runs in-process, so its progress is read back here rather than from the database.
export type CoverProgress = CoverSummary & { running: boolean; done: number; total: number };

let progress: CoverProgress = { running: false, done: 0, total: 0, embedded: 0, written: 0, skipped: 0, failed: 0 };

export const readCoverProgress = (): CoverProgress => progress;

const run = (args: string[]): Promise<{ ok: boolean; output: string }> =>
  new Promise((resolve) => {
    execFile(ffmpeg(), args, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve({ ok: error === null, output: stdout });
    });
  });

const extensionOf = (name: string): string => extname(name).toLowerCase();

const imageFilesIn = (folder: string): string[] | null => {
  const entries = readFolderEntries(folder);
  if (entries === null) return null;
  return entries
    .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(extensionOf(entry.name)))
    .map((entry) => entry.name);
};

// A second input must exist, so a null sink is all this needs: mapping the picture stream into it succeeds for
// a file that carries one and fails for audio-only. That keeps the whole feature on the single bundled binary
// instead of needing ffprobe beside it.
const hasPicture = async (file: string): Promise<boolean> => {
  const result = await run(["-v", "error", "-i", file, "-map", "0:v", "-c", "copy", "-f", "null", "-"]);
  return result.ok;
};

// The file's identity for cache purposes. A rewrite of any kind changes one of these two, which is what makes the
// cached answer safe to trust: an embed, a re-download and a manual edit all move the mtime.
const stampOf = (file: string): { size: number; mtimeMs: number } | null => {
  try {
    const info = statSync(file);
    return { size: info.size, mtimeMs: Math.round(info.mtimeMs) };
  } catch {
    return null;
  }
};

// Answers "does this file carry art?" from the cache when the file has not changed since the last answer, and probes
// with ffmpeg when it has. A whole-library pass asks the same questions every run, and a probe on a network volume
// costs a process spawn plus a full read while a stat costs microseconds — so the cache is the difference between a
// pass that is dominated by rediscovering known facts and one that is dominated by real work.
const hasPictureCached = async (db: DatabaseSync, file: string): Promise<boolean> => {
  const stamp = stampOf(file);
  if (stamp === null) return false;
  const cached = db
    .prepare("SELECT size, mtime_ms AS mtimeMs, has_art AS hasArt FROM file_art_cache WHERE path = ?")
    .get(file) as { size: number; mtimeMs: number; hasArt: number } | undefined;
  if (cached !== undefined && cached.size === stamp.size && cached.mtimeMs === stamp.mtimeMs) return cached.hasArt === 1;

  const hasArt = await hasPicture(file);
  rememberArt(db, file, hasArt);
  return hasArt;
};

// Records the answer under the file's *current* stamp. Called again after an embed, so the entry describes the file
// as it now sits rather than as it was before this pass rewrote it.
const rememberArt = (db: DatabaseSync, file: string, hasArt: boolean): void => {
  const stamp = stampOf(file);
  if (stamp === null) return;
  db.prepare(
    `INSERT INTO file_art_cache (path, size, mtime_ms, has_art) VALUES (?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, has_art = excluded.has_art`,
  ).run(file, stamp.size, stamp.mtimeMs, hasArt ? 1 : 0);
};

// Streams are copied, never re-encoded, so tags and bit depth survive. -map 0:a drops any picture the file
// already had, which is what keeps a second pass from stacking images. The temp file is only swapped in once
// ffmpeg has written all of it, so a failed embed never leaves a half-written track.
const embedPicture = async (audio: string, image: string): Promise<boolean> => {
  const target = `${audio}.cover-tmp${extname(audio)}`;
  const result = await run([
    "-v", "error",
    "-y",
    "-i", audio,
    "-i", image,
    "-map", "0:a",
    "-map", "1:v",
    "-c:a", "copy",
    // A JPEG is used as it is; anything else is re-encoded, since FLAC and MP3 only carry JPEG art.
    "-c:v", extensionOf(image) === ".jpg" || extensionOf(image) === ".jpeg" ? "copy" : "mjpeg",
    "-disposition:v", "attached_pic",
    "-metadata:s:v", "title=Album cover",
    "-metadata:s:v", "comment=Cover (front)",
    target,
  ]);
  if (!result.ok) {
    if (existsSync(target)) unlinkSync(target);
    return false;
  }
  renameSync(target, audio);
  return true;
};

const fetchImage = async (url: string, fetchImpl: typeof fetch): Promise<Uint8Array | null> => {
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) return null;
    if (!(response.headers.get("content-type") ?? "").startsWith("image/")) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength === 0 || bytes.byteLength > MAX_COVER_BYTES ? null : bytes;
  } catch {
    return null;
  }
};

// An image already in the folder is embedded as it is, so a cover the user picked by hand wins over Discogs
// and a folder written by an older pass costs no request.
const imageFor = async (
  folder: string,
  row: CoverRow,
  fetchImpl: typeof fetch,
  scratch: string,
): Promise<string | null> => {
  const listed = imageFilesIn(folder);
  if (listed === null) return null;
  const existing = listed.sort()[0];
  if (existing !== undefined) return join(folder, existing);
  for (const url of [row.coverUrl, row.thumbUrl]) {
    if (url === null) continue;
    const image = await fetchImage(url, fetchImpl);
    if (image === null) continue;
    const path = join(scratch, `cover-${String(row.releaseId)}.jpg`);
    writeFileSync(path, image);
    return path;
  }
  return null;
};

// Removes the loose images once the art is inside the audio. A folder whose files cannot hold a picture keeps
// them, since deleting the only copy of the cover would be worse than a stray jpeg.
const dropImages = (folder: string): void => {
  const images = imageFilesIn(folder);
  if (images === null) return;
  for (const name of images) unlinkSync(join(folder, name));
};

// WAV, AIFF, AAC and Ogg cannot hold a picture, so such a folder gets the image beside the audio instead: the
// album still shows in a player that reads folder art, and nothing is thrown away.
const copyCoverBeside = (folder: string, image: string): boolean => {
  try {
    copyFileSync(image, join(folder, COVER_FILE));
    return true;
  } catch {
    return false;
  }
};

type FolderResult = "embedded" | "written" | "skipped" | "failed";

const coverFolder = async (
  db: DatabaseSync,
  row: CoverRow,
  folder: string,
  fetchImpl: typeof fetch,
  scratch: string,
): Promise<FolderResult> => {
  if (!existsSync(folder)) return "skipped";

  const audio = audioFilesIn(folder);
  if (audio === null) return "failed";
  if (audio.length === 0) return "skipped";

  // One probe per file, but the probes wait on the volume rather than on each other, so they run together. The
  // order of `bare` is what the embeds follow, so results are gathered by index rather than by completion.
  const probe = audio.map((name, index) => ({ name, index }));
  const pictured = new Array<boolean>(probe.length);
  await runPool(probe, PROBE_CONCURRENCY, async ({ name, index }) => {
    pictured[index] = await hasPictureCached(db, join(folder, name));
  });
  const bare = probe.filter((entry) => !pictured[entry.index]).map((entry) => entry.name);
  if (bare.length === 0) {
    dropImages(folder);
    return "skipped";
  }

  const image = await imageFor(folder, row, fetchImpl, scratch);
  let embedded = 0;
  let uncovered = 0;
  for (const name of bare) {
    if (image !== null && PICTURE_CONTAINERS.has(extensionOf(name)) && (await embedPicture(join(folder, name), image))) {
      // The embed just rewrote the file, so its old stamp names bytes that no longer exist. Record the answer
      // against the file as it now sits, or the next pass probes it again.
      rememberArt(db, join(folder, name), true);
      embedded += 1;
      continue;
    }
    uncovered += 1;
  }

  // Every track carries the art, so the loose images are now redundant.
  if (uncovered === 0) {
    dropImages(folder);
    return "embedded";
  }

  // Something cannot hold art (a WAV, or a container ffmpeg refused), so an image beside the audio is the
  // fallback. An image already there is left alone, which keeps a cover picked by hand.
  const images = imageFilesIn(folder);
  const alreadyThere = images !== null && images.length > 0;
  const written = alreadyThere || image === null ? false : copyCoverBeside(folder, image);
  if (embedded > 0) return "embedded";
  if (written) return "written";
  return alreadyThere ? "skipped" : "failed";
};

// Puts the cover of every release already in the library where it can live: inside the audio files when the
// container allows it, as a cover.jpg beside them otherwise. Safe to run twice: art already inside a file is
// left alone, a folder that already has an image keeps it, and an image on disk is reused instead of fetched.
// A release with no recorded folder is matched to its "Artist - Title" directory when that exists unclaimed.
// One pass at a time: a second press while the first runs joins it rather than starting a twin.
export const fillMissingCovers = async (
  db: DatabaseSync,
  options: { fetchImpl?: typeof fetch; libraryDir?: string } = {},
): Promise<CoverSummary> => {
  if (progress.running) return progress;
  await assertFfmpeg();
  const fetchImpl = options.fetchImpl ?? fetch;
  const libraryDir = options.libraryDir ?? "";
  const rows = db.prepare(COVER_ROWS_SQL).all() as CoverRow[];
  const scratch = mkdtempSync(join(tmpdir(), "cover-art-"));
  progress = { running: true, done: 0, total: rows.length, embedded: 0, written: 0, skipped: 0, failed: 0 };
  try {
    // Each release is its own folder, so a lane per release never has two workers in one directory. The work is
    // dominated by waiting on the volume (an art probe on a network share is ~300 ms of idle), which is what makes
    // running several at once worth it. Kept modest: this is a whole-library pass, not a race.
    await runPool(rows, COVER_CONCURRENCY, async (row) => {
      const folder = folderFor(row, libraryDir, claimedFolders(db, row.releaseId), existsSync);
      if (folder === null) {
        progress.skipped += 1;
      } else {
        progress[await coverFolder(db, row, folder, fetchImpl, scratch)] += 1;
      }
      progress.done += 1;
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    progress = { ...progress, running: false };
  }
  return { embedded: progress.embedded, written: progress.written, skipped: progress.skipped, failed: progress.failed };
};

// The per-download path: called after a release settles, so a folder that just arrived gets its cover.
// Returns false when there was nothing to do, which is every release not fully downloaded. The caller has just
// moved the files, so the row always has a folder here; a libraryDir is still accepted for the same guess.
export const ensureCoverArt = async (
  db: DatabaseSync,
  releaseId: number,
  fetchImpl: typeof fetch = fetch,
  libraryDir = "",
): Promise<boolean> => {
  const row = db.prepare(`SELECT ${COVER_ROW_COLUMNS} FROM releases WHERE release_id = ?`).get(releaseId) as CoverRow | undefined;
  if (row === undefined) return false;
  const scratch = mkdtempSync(join(tmpdir(), "cover-art-"));
  try {
    const folder = folderFor(row, libraryDir, claimedFolders(db, releaseId), existsSync);
    if (folder === null) return false;
    const result = await coverFolder(db, row, folder, fetchImpl, scratch);
    return result === "embedded" || result === "written";
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};
