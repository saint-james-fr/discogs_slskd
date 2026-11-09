import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { AUDIO_EXTENSIONS } from "../search/audio.ts";

// The cover goes inside the audio file, never beside it: a folder holds only music, and a track copied
// anywhere on its own still shows its album. ffmpeg does that, so it has to be on PATH.
const MAX_COVER_BYTES = 20 * 1024 * 1024;

// Where Homebrew and Docker-style installers put ffmpeg. A double-clicked app gets launchd's PATH, which has
// neither, so the two directories are appended the first time the pass needs them.
const BINARY_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];

const ensureFfmpegOnPath = (): void => {
  const current = process.env.PATH ?? "";
  const known = new Set(current.split(":"));
  const missing = BINARY_DIRS.filter((dir) => !known.has(dir) && existsSync(join(dir, "ffmpeg")));
  if (missing.length > 0) process.env.PATH = `${current}:${missing.join(":")}`;
};

// The Settings pass is the one place the user is waiting on this, so a missing ffmpeg is reported there instead
// of showing up as every folder failing for no stated reason.
const assertFfmpeg = async (): Promise<void> => {
  ensureFfmpegOnPath();
  const result = await run("ffmpeg", ["-version"]);
  if (!result.ok) {
    throw new Error("ffmpeg is not installed or not on PATH. Install it with `brew install ffmpeg` and try again.");
  }
};

// Containers that hold an attached picture. WAV, AIFF, AAC and Ogg do not, so their files are left alone.
const PICTURE_CONTAINERS: ReadonlySet<string> = new Set([".flac", ".mp3", ".m4a", ".mp4"]);

// Image files a download may have left in the folder. They are removed once the art is inside the audio.
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"]);

// Where the cover goes when a folder's files cannot carry it.
const COVER_FILE = "cover.jpg";

type CoverRow = {
  releaseId: number;
  folder: string;
  coverUrl: string | null;
  thumbUrl: string | null;
};

// Every release already on disk, whatever its status: a folder can be there from an earlier download even when
// the release is failed or half-found, and its art is just as missing. cover_url is the full-size image,
// thumb_url the 150px one.
const COVER_ROWS_SQL = `SELECT release_id AS releaseId, library_path AS folder, cover_url AS coverUrl, thumb_url AS thumbUrl
  FROM releases
  WHERE library_path IS NOT NULL`;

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

const run = (file: string, args: string[]): Promise<{ ok: boolean; output: string }> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve({ ok: error === null, output: stdout });
    });
  });

const extensionOf = (name: string): string => extname(name).toLowerCase();

// Files of the folder the audio side knows about, so a stray .wav is not mistaken for a cover. A half-written
// temp from a pass that was killed is not a track either, or it would be embedded instead of the real file.
const audioFilesIn = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.includes(".cover-tmp"))
    .filter((entry) => AUDIO_EXTENSIONS.has(extensionOf(entry.name).slice(1)))
    .map((entry) => entry.name);

const imageFilesIn = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(extensionOf(entry.name)))
    .map((entry) => entry.name);

// ffprobe prints a line per stream; a picture stream is reported as one, an audio-only file prints nothing.
const hasPicture = async (file: string): Promise<boolean> => {
  const result = await run("ffprobe", [
    "-v", "error",
    "-select_streams", "v",
    "-show_entries", "stream=codec_name",
    "-of", "csv=p=0",
    file,
  ]);
  return result.ok && result.output.trim() !== "";
};

// Streams are copied, never re-encoded, so tags and bit depth survive. -map 0:a drops any picture the file
// already had, which is what keeps a second pass from stacking images. The temp file is only swapped in once
// ffmpeg has written all of it, so a failed embed never leaves a half-written track.
const embedPicture = async (audio: string, image: string): Promise<boolean> => {
  const target = `${audio}.cover-tmp${extname(audio)}`;
  const result = await run("ffmpeg", [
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
  const existing = imageFilesIn(folder).sort()[0];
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
  for (const name of imageFilesIn(folder)) unlinkSync(join(folder, name));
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

// WAV, AIFF, AAC and Ogg cannot hold a picture, so such a folder gets a cover.jpg beside the audio instead:
// the album still shows in a player that reads folder art, and nothing is lost. An image already there is left
// alone, so a cover picked by hand survives.
const writeCoverBeside = async (row: CoverRow, fetchImpl: typeof fetch, scratch: string): Promise<boolean> => {
  if (imageFilesIn(row.folder).length > 0) return false;
  const image = await imageFor(row.folder, row, fetchImpl, scratch);
  if (image === null) return false;
  copyFileSync(image, join(row.folder, COVER_FILE));
  return true;
};

const coverFolder = async (row: CoverRow, fetchImpl: typeof fetch, scratch: string): Promise<FolderResult> => {
  if (!existsSync(row.folder)) return "skipped";

  const audio = audioFilesIn(row.folder);
  if (audio.length === 0) return "skipped";

  const bare: string[] = [];
  for (const name of audio) {
    if (!(await hasPicture(join(row.folder, name)))) bare.push(name);
  }
  if (bare.length === 0) {
    dropImages(row.folder);
    return "skipped";
  }

  const image = await imageFor(row.folder, row, fetchImpl, scratch);
  let embedded = 0;
  let uncovered = 0;
  for (const name of bare) {
    if (image !== null && PICTURE_CONTAINERS.has(extensionOf(name)) && (await embedPicture(join(row.folder, name), image))) {
      embedded += 1;
      continue;
    }
    uncovered += 1;
  }

  // Every track carries the art, so the loose images are now redundant.
  if (uncovered === 0) {
    dropImages(row.folder);
    return "embedded";
  }

  // Something cannot hold art (a WAV, or a container ffmpeg refused), so an image beside the audio is the
  // fallback. An image already there is left alone, which keeps a cover picked by hand.
  const alreadyThere = imageFilesIn(row.folder).length > 0;
  const written = alreadyThere || image === null ? false : copyCoverBeside(row.folder, image);
  if (embedded > 0) return "embedded";
  if (written) return "written";
  return alreadyThere ? "skipped" : "failed";
};

// Puts the cover of every release already in the library where it can live: inside the audio files when the
// container allows it, as a cover.jpg beside them otherwise. Safe to run twice: art already inside a file is
// left alone, a folder that already has an image keeps it, and an image on disk is reused instead of fetched.
// One pass at a time: a second press while the first runs joins it rather than starting a twin.
export const fillMissingCovers = async (
  db: DatabaseSync,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<CoverSummary> => {
  if (progress.running) return progress;
  await assertFfmpeg();
  const fetchImpl = options.fetchImpl ?? fetch;
  const rows = db.prepare(COVER_ROWS_SQL).all() as CoverRow[];
  const scratch = mkdtempSync(join(tmpdir(), "cover-art-"));
  progress = { running: true, done: 0, total: rows.length, embedded: 0, written: 0, skipped: 0, failed: 0 };
  try {
    for (const row of rows) {
      progress[await coverFolder(row, fetchImpl, scratch)] += 1;
      progress.done += 1;
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    progress = { ...progress, running: false };
  }
  return { embedded: progress.embedded, written: progress.written, skipped: progress.skipped, failed: progress.failed };
};

// The per-download path: called after a release settles, so a folder that just arrived gets its cover.
// Returns false when there was nothing to do, which is every release not fully downloaded.
export const ensureCoverArt = async (
  db: DatabaseSync,
  releaseId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> => {
  const row = db.prepare(`${COVER_ROWS_SQL} AND release_id = ?`).get(releaseId) as CoverRow | undefined;
  if (row === undefined) return false;
  ensureFfmpegOnPath();
  const scratch = mkdtempSync(join(tmpdir(), "cover-art-"));
  try {
    const result = await coverFolder(row, fetchImpl, scratch);
    return result === "embedded" || result === "written";
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};
