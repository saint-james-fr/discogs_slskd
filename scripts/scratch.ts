// A throwaway, persistent copy of the app for manual testing: its own database, its own fake slskd, no real
// network and no real credentials. Re-running reuses whatever you left behind; --reset starts clean.
//
//   yarn scratch          boot on http://127.0.0.1:3300 (server) + 3301 (vite)
//   yarn scratch --reset   wipe data/scratch first
//   yarn scratch --no-ui   server only, for curl/app.inject-style poking
//
// Nothing here reads the repo .env, so the real slskd and the real library are never touched.

import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SlskdFile } from "../src/slskd/types.ts";
import { FAKE_API_KEY, startFakeSlskd } from "../tests/helpers/fake-slskd.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRATCH = join(ROOT, "data", "scratch");
// A range nobody's dev server sits on. 3300 was taken by an unrelated process once and the health check then
// answered for the wrong server, so a busy port is now a refusal rather than a mystery.
const SERVER_PORT = 3310;
const VITE_PORT = 3311;
const CONTROL_PORT = 3312;
const BASE = `http://127.0.0.1:${SERVER_PORT}`;

const args = new Set(process.argv.slice(2));
const reset = args.has("--reset");
const withUi = !args.has("--no-ui");

const dirs = {
  downloads: join(SCRATCH, "downloads"),
  incomplete: join(SCRATCH, "incomplete"),
  library: join(SCRATCH, "library"),
};

// Three peers with different quality, one that accepts and then rejects, one that never answers a search. Enough
// shapes to reach contested, below-floor, rejected and offline without touching anything real.
const trackNames = ["01 One", "02 Two", "03 Three"];

const file = (searchText: string, track: string, extension: string, size: number, bitRate: number | null): SlskdFile => ({
  filename: `Music\\${searchText}\\${track}.${extension}`,
  size,
  extension,
  bitRate,
  bitDepth: extension === "flac" ? 16 : null,
  sampleRate: 44100,
  length: 240,
  isLocked: false,
});

const flacFor = (searchText: string, tracks = trackNames): SlskdFile[] =>
  tracks.map((track) => file(searchText, track, "flac", 30_000_000, null));

const mp3For = (searchText: string, tracks = trackNames): SlskdFile[] =>
  tracks.map((track) => file(searchText, track, "mp3", 10_000_000, 320));

const PEER_FLAC = "peer-flac";
const PEER_MP3 = "peer-mp3";
const PEER_PARTIAL = "peer-partial";
const PEER_BANNED = "peer-banned";
const PEER_OFFLINE = "peer-offline";

const respondFor = (searchText: string, username: string): SlskdFile[] => {
  switch (username) {
    case PEER_FLAC:
      return flacFor(searchText);
    case PEER_MP3:
      return mp3For(searchText);
    case PEER_PARTIAL:
      return flacFor(searchText, trackNames.slice(0, 1));
    case PEER_BANNED:
      return flacFor(searchText);
    default:
      return flacFor(searchText);
  }
};

const portIsFree = async (port: number): Promise<boolean> => {
  const probe = createServer();
  const free = await new Promise<boolean>((resolve) => {
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
  return free;
};

const waitForHealth = async (ms = 40_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`scratch server did not answer ${BASE}/api/health within ${ms}ms`);
};

const importFixture = async (): Promise<string> => {
  const text = readFileSync(join(ROOT, "tests", "fixtures", "collection.csv"), "utf8");
  const response = await fetch(`${BASE}/api/imports`, {
    method: "POST",
    headers: { "Content-Type": "text/csv", "x-filename": "scratch.csv" },
    body: text,
  });
  const body = (await response.json()) as { recordsNew?: number; error?: string };
  if (!response.ok) throw new Error(body.error ?? `import failed with ${response.status}`);
  return `${body.recordsNew ?? 0} releases imported from tests/fixtures/collection.csv`;
};

// A tiny switchboard so you can make a peer misbehave mid-scenario without editing code:
//   curl -s -XPOST localhost:3302/ctl -d '{"bannedPeers":["peer-mp3"]}'
const startControl = (fake: Awaited<ReturnType<typeof startFakeSlskd>>): ReturnType<typeof createServer> => {
  const server = createServer((request, response) => {
    if (request.method === "GET") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          peers: fake.peers,
          bannedPeers: [...fake.bannedPeers],
          offlinePeers: [...fake.offlinePeers],
          holdPeers: Object.fromEntries(fake.holdPeers),
          failingFiles: [...fake.failingFiles],
          serverLink: fake.serverLink,
          enqueuedBatches: fake.enqueued.length,
        }),
      );
      return;
    }
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const patch = JSON.parse(body || "{}") as {
        peers?: string[];
        bannedPeers?: string[];
        offlinePeers?: string[];
        holdPeers?: Record<string, "queued" | "stalled">;
        failingFiles?: string[];
        serverLink?: { up?: boolean; connected?: boolean; loggedIn?: boolean };
      };
      if (patch.serverLink !== undefined) {
        Object.assign(fake.serverLink, patch.serverLink);
      }
      if (patch.peers !== undefined) {
        fake.peers.length = 0;
        fake.peers.push(...patch.peers);
      }
      if (patch.bannedPeers !== undefined) {
        fake.bannedPeers.clear();
        for (const peer of patch.bannedPeers) fake.bannedPeers.add(peer);
      }
      if (patch.offlinePeers !== undefined) {
        fake.offlinePeers.clear();
        for (const peer of patch.offlinePeers) fake.offlinePeers.add(peer);
      }
      if (patch.holdPeers !== undefined) {
        fake.holdPeers.clear();
        for (const [peer, mode] of Object.entries(patch.holdPeers)) fake.holdPeers.set(peer, mode);
      }
      if (patch.failingFiles !== undefined) {
        fake.failingFiles.clear();
        for (const name of patch.failingFiles) fake.failingFiles.add(name);
      }
      response.writeHead(204).end();
    });
  });
  server.listen(CONTROL_PORT, "127.0.0.1");
  return server;
};

const children: ChildProcess[] = [];
const shutdown = (): void => {
  for (const child of children) child.kill("SIGTERM");
};

if (reset) rmSync(SCRATCH, { recursive: true, force: true });
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });

const busy = [];
for (const port of [SERVER_PORT, VITE_PORT, CONTROL_PORT]) {
  if (!(await portIsFree(port))) busy.push(port);
}
if (busy.length > 0) {
  console.error(`scratch needs ports ${busy.join(", ")} and something else is listening there. Stop it first.`);
  process.exit(1);
}

const fake = await startFakeSlskd({ respond: respondFor, downloadsDir: dirs.downloads });
fake.peers.push(PEER_FLAC, PEER_MP3, PEER_PARTIAL, PEER_BANNED, PEER_OFFLINE);
fake.bannedPeers.add(PEER_BANNED);
fake.offlinePeers.add(PEER_OFFLINE);

const control = startControl(fake);

const server = spawn(process.execPath, ["--import", "tsx", join(ROOT, "src", "server.ts")], {
  cwd: ROOT,
  stdio: "inherit",
  env: {
    ...process.env,
    DARKSOULSEEK_DATA: SCRATCH,
    DARKSOULSEEK_RESOURCES: ROOT,
    DARKSOULSEEK_WEB: join(ROOT, "dist", "web"),
    DB_PATH: "app.db",
    APP_PORT: String(SERVER_PORT),
    SLSKD_API_KEY: FAKE_API_KEY,
    SLSKD_URL: fake.baseUrl,
    SLSKD_DOWNLOADS_HOST_DIR: dirs.downloads,
    SLSKD_INCOMPLETE_HOST_DIR: dirs.incomplete,
    LIBRARY_DIR: dirs.library,
    BATCH_SIZE: "5",
    SEARCH_TIMEOUT_MS: "2000",
  },
});
children.push(server);

try {
  await waitForHealth();
  // Reused scratch keeps its collection; a fresh one gets the fixture.
  const listed = (await (await fetch(`${BASE}/api/releases?limit=1`)).json()) as { total?: number };
  console.log(
    (listed.total ?? 0) === 0
      ? `\n${await importFixture()}`
      : `\nreusing ${SCRATCH} (${listed.total} releases already there)`,
  );
} catch (error) {
  console.error(error);
  shutdown();
  control.close();
  await fake.close();
  process.exit(1);
}

if (withUi) {
  const viteConfig = join(SCRATCH, "vite.config.ts");
  writeFileSync(
    viteConfig,
    `import vue from "@vitejs/plugin-vue";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  root: ${JSON.stringify(join(ROOT, "web"))},\n  plugins: [vue()],\n  server: {\n    host: "127.0.0.1",\n    port: ${VITE_PORT},\n    strictPort: true,\n    proxy: { "/api": { target: ${JSON.stringify(BASE)}, ws: true } },\n  },\n});\n`,
  );
  const vite = spawn(process.execPath, ["--import", "tsx", join(ROOT, "node_modules", "vite", "bin", "vite.js"), "--config", viteConfig], {
    cwd: ROOT,
    stdio: "inherit",
  });
  children.push(vite);
}

console.log(`
scratch is up
  ui      http://127.0.0.1:${withUi ? VITE_PORT : `${SERVER_PORT} (built dist/web)`}
  api     ${BASE}
  peers   curl -s localhost:${CONTROL_PORT} | jq
  switch  curl -s -XPOST localhost:${CONTROL_PORT}/ctl -d '{"bannedPeers":["peer-mp3"]}'
  data    ${SCRATCH}
  stop    Ctrl-C
`);

const stop = (): void => {
  shutdown();
  control.close();
  void fake.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
server.on("exit", (code) => {
  if (code !== 0) console.error(`scratch server exited with ${code}`);
  stop();
});
