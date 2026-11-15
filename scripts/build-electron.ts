import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { build } from "esbuild";

import { fetchWindowsFfmpeg } from "./fetch-ffmpeg-win.ts";
import { fetchSlskd, slskdTargetForElectronPlatform, type SlskdTarget } from "./fetch-slskd.ts";

// Three outputs, one per process. The server bundles its dependencies so the .app ships no node_modules; the
// two Electron files stay small and are bundled to CommonJS, which is what the shell loads.
//
// --target=win32-x64 builds the Windows payload from anything (a Mac cross-build for the Drive upload). The
// server and Electron bundles are platform-independent JavaScript, so only the two binaries differ.

const root = join(import.meta.dirname, "..");
const out = join(root, "dist");

export type BuildTarget = "darwin-arm64" | "win32-x64";

const readTarget = (): BuildTarget => {
  const flag = process.argv.find((arg) => arg.startsWith("--target="));
  const value = flag?.slice("--target=".length) ?? "darwin-arm64";
  if (value !== "darwin-arm64" && value !== "win32-x64") {
    throw new Error(`build-electron: unknown --target=${value} (darwin-arm64 | win32-x64)`);
  }
  return value;
};

const target = readTarget();
// The slskd runtime target: a darwin-arm64 Electron build fetches the arm64 slskd, win32-x64 the x64 one.
const slskdTarget: SlskdTarget =
  target === "win32-x64" ? "win32-x64" : slskdTargetForElectronPlatform("darwin", process.arch);

rmSync(join(out, "server"), { recursive: true, force: true });
rmSync(join(out, "electron"), { recursive: true, force: true });

// slskd ships as a resource: a self-contained binary, not a container. Fetched and checksum-verified on the
// first build after a version bump, cached afterwards (the fetch script keeps a .version file for that).
const slskd = await fetchSlskd(slskdTarget, out);
console.log(`build-electron: slskd ${slskdTarget} ${slskd.cached ? "cached" : "fetched"} -> ${dirname(slskd.path)}`);

// Cover art shells out to ffmpeg, so it ships as a resource and the user is never asked to install it. Copied
// rather than referenced in node_modules, which a packaged app does not carry.
//
// ffmpeg-static installs only the host's build at node_modules/ffmpeg-static/ffmpeg. A cross-build cannot take
// the host binary: a Mach-O ffmpeg inside a Windows installer would fail on the user's machine. The Windows copy
// is fetched and hash-pinned by fetch-ffmpeg-win.ts, so the payload matches the target it is built for.
const ffmpegName = target === "win32-x64" ? "ffmpeg.exe" : "ffmpeg";
const ffmpegSource =
  target === "win32-x64"
    ? await fetchWindowsFfmpeg()
    : join(root, "node_modules", "ffmpeg-static", "ffmpeg");

// Per target, like slskd: a shared dist/ffmpeg is whichever platform built last, and a Mach-O ffmpeg packed into a
// Windows installer fails on the user's machine with nothing in this repo to catch it. electron-builder maps
// exactly one of these folders onto <resources>/ffmpeg.
const ffmpegOut = join(out, `ffmpeg-${target}`);
rmSync(join(out, "ffmpeg"), { recursive: true, force: true });
rmSync(ffmpegOut, { recursive: true, force: true });
mkdirSync(ffmpegOut, { recursive: true });
copyFileSync(ffmpegSource, join(ffmpegOut, ffmpegName));
console.log(`build-electron: ffmpeg ${ffmpegName} <- ${ffmpegSource}`);

await build({
  entryPoints: [join(root, "src", "server.ts")],
  outfile: join(out, "server", "server.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  sourcemap: false,
  // node:sqlite and friends are built in; everything else is bundled.
  external: ["node:*"],
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: "info",
});

await build({
  entryPoints: { main: join(root, "electron", "main.ts"), preload: join(root, "electron", "preload.ts") },
  outdir: join(out, "electron"),
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  external: ["electron"],
  // src/build-info.ts resolves build-info.json beside main.cjs; CJS bundles need __dirname, not import_meta = {}.
  define: { "import.meta.dirname": "__dirname", "import.meta.url": "__import_meta_url" },
  banner: {
    js: 'const __import_meta_url = require("node:url").pathToFileURL(__filename).href;',
  },
  logLevel: "info",
});

// The splash is a file page, so the artwork has to sit beside the html. The master also ships in
// extraResources for the Dock icon; that copy lives outside the asar, where a relative URL cannot reach it.
copyFileSync(join(root, "electron", "splash.html"), join(out, "electron", "splash.html"));
if (existsSync(join(root, "build-info.json"))) {
  copyFileSync(join(root, "build-info.json"), join(out, "electron", "build-info.json"));
  copyFileSync(join(root, "build-info.json"), join(out, "server", "build-info.json"));
}
copyFileSync(
  join(root, "electron", "assets", "darksoulseek", "darksoulseek.png"),
  join(out, "electron", "darksoulseek.png"),
);
