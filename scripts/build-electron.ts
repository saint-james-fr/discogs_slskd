import { rmSync } from "node:fs";
import { join } from "node:path";

import { build } from "esbuild";

// Three outputs, one per process. The server bundles its dependencies so the .app ships no node_modules; the
// two Electron files stay small and are bundled to CommonJS, which is what the shell loads.

const root = join(import.meta.dirname, "..");
const out = join(root, "dist");

rmSync(join(out, "server"), { recursive: true, force: true });
rmSync(join(out, "electron"), { recursive: true, force: true });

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
