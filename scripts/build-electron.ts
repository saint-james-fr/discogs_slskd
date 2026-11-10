import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { build } from "esbuild";

import { fetchSlskd } from "./fetch-slskd.ts";

// Three outputs, one per process. The server bundles its dependencies so the .app ships no node_modules; the
// two Electron files stay small and are bundled to CommonJS, which is what the shell loads.

const root = join(import.meta.dirname, "..");
const out = join(root, "dist");

rmSync(join(out, "server"), { recursive: true, force: true });
rmSync(join(out, "electron"), { recursive: true, force: true });
rmSync(join(out, "ffmpeg"), { recursive: true, force: true });

// slskd ships as a resource: a self-contained binary, not a container. Fetched and checksum-verified on the
// first build after a version bump, cached afterwards (the fetch script keeps dist/slskd/.version for that).
await fetchSlskd(join(out, "slskd"));

// Cover art shells out to this, so it ships as a resource and the user is never asked to install ffmpeg. Copied
// rather than referenced in node_modules, which a packaged app does not carry. ffmpeg-static installs a
// platform-specific build (and ".exe" on Windows), so this copies whatever npm put there under the same name.
const ffmpegName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
mkdirSync(join(out, "ffmpeg"), { recursive: true });
copyFileSync(join(root, "node_modules", "ffmpeg-static", ffmpegName), join(out, "ffmpeg", ffmpegName));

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
