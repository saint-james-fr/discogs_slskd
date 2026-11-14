import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

// The Windows ffmpeg that ships inside the Windows payload, alongside the host's copy from ffmpeg-static.
//
// `ffmpeg-static` installs only the host's binary, so a Mac cross-build has nothing Windows-shaped to copy. Its
// release publishes one .gz per platform, so this fetches the win32-x64 one into a sibling folder the build
// reads, which keeps the payload honest: a Mach-O ffmpeg inside a Windows installer would fail on the user's
// machine, and nothing would catch it here.
//
// Pinned by URL and hash, the same way slskd is: a release that changes underneath the build fails instead of
// shipping silently.

const FFMPEG_STATIC_VERSION = "b6.1.1";
const ARCHIVE_URL = `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_STATIC_VERSION}/ffmpeg-win32-x64.gz`;
const ARCHIVE_SHA256 = "8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77";

const root = join(import.meta.dirname, "..");
export const WIN_FFMPEG_DIR = join(root, "node_modules", "ffmpeg-static-win32-x64");
export const WIN_FFMPEG_PATH = join(WIN_FFMPEG_DIR, "ffmpeg.exe");

export const fetchWindowsFfmpeg = async (force = false): Promise<string> => {
  if (!force && existsSync(WIN_FFMPEG_PATH)) return WIN_FFMPEG_PATH;
  console.log(`fetchWindowsFfmpeg: downloading ${ARCHIVE_URL}`);
  const response = await fetch(ARCHIVE_URL, { redirect: "follow" });
  if (!response.ok) throw new Error(`fetchWindowsFfmpeg: ${ARCHIVE_URL} answered HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const actual = createHash("sha256").update(archive).digest("hex");
  if (actual !== ARCHIVE_SHA256) {
    throw new Error(`fetchWindowsFfmpeg: checksum mismatch\n  expected ${ARCHIVE_SHA256}\n  actual   ${actual}`);
  }
  mkdirSync(WIN_FFMPEG_DIR, { recursive: true });
  writeFileSync(WIN_FFMPEG_PATH, gunzipSync(archive));
  console.log(`fetchWindowsFfmpeg: wrote ${WIN_FFMPEG_PATH}`);
  return WIN_FFMPEG_PATH;
};

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes("--pin")) {
    const response = await fetch(ARCHIVE_URL, { redirect: "follow" });
    const archive = Buffer.from(await response.arrayBuffer());
    console.log(createHash("sha256").update(archive).digest("hex"));
  } else {
    await fetchWindowsFfmpeg(process.argv.includes("--force"));
  }
}
