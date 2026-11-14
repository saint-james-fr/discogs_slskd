import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");

const HEALTH_TIMEOUT_MS = 25_000;
const POLL_MS = 250;

type Layout = {
  serverEntry: string;
  webDir: string;
  resourcesDir: string;
};

// Two packaged shapes: a macOS .app keeps resources under Contents/Resources, and electron-builder's Windows
// output keeps them in resources/ beside the exe. Only the layout differs; the smoke test is identical.
const layoutFromApp = (appPath: string): Layout => {
  const resolved = resolve(appPath);
  const macResources = join(resolved, "Contents", "Resources");
  const resources = existsSync(macResources) ? macResources : join(resolved, "resources");
  return {
    serverEntry: join(resources, "server", "server.js"),
    webDir: join(resources, "web"),
    resourcesDir: resources,
  };
};

const layoutFromDist = (): Layout => ({
  serverEntry: join(root, "dist", "server", "server.js"),
  webDir: join(root, "dist", "web"),
  resourcesDir: root,
});

const readArgApp = (): string | null => {
  const flag = process.argv.find((arg) => arg.startsWith("--app="));
  if (flag !== undefined) return flag.slice("--app=".length);
  const index = process.argv.indexOf("--app");
  if (index >= 0 && process.argv[index + 1] !== undefined) return process.argv[index + 1] ?? null;
  return null;
};

const layout = (): Layout => {
  const app = readArgApp();
  if (app !== null) return layoutFromApp(resolve(app));
  return layoutFromDist();
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const tail = (chunks: Buffer[]): string => {
  const text = Buffer.concat(chunks).toString("utf8");
  return text.length > 4_000 ? `…${text.slice(-4_000)}` : text;
};

const waitForHealth = async (port: number, deadline: number): Promise<boolean> => {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok) return true;
    } catch {
      // Not listening yet.
    }
    await sleep(POLL_MS);
  }
  return false;
};

const paths = layout();
for (const [label, file] of [
  ["server bundle", paths.serverEntry],
  ["web build", paths.webDir],
] as const) {
  if (!existsSync(file)) {
    console.error(`verify-packaged-boot: missing ${label} at ${file}`);
    process.exit(1);
  }
}

const dataDir = mkdtempSync(join(tmpdir(), "darksoulseek-boot-"));
const port = 38_400 + Math.floor(Math.random() * 500);
const stderrChunks: Buffer[] = [];
const stdoutChunks: Buffer[] = [];

let child: ChildProcess | null = spawn(process.execPath, [paths.serverEntry], {
  env: {
    ...process.env,
    DARKSOULSEEK_DATA: dataDir,
    DARKSOULSEEK_RESOURCES: paths.resourcesDir,
    DARKSOULSEEK_WEB: paths.webDir,
    APP_PORT: String(port),
    NODE_ENV: "production",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));

const started = Date.now();
const healthy = await waitForHealth(port, started + HEALTH_TIMEOUT_MS);

const killChild = (): void => {
  if (child === null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    // Already gone.
  }
  child = null;
};

killChild();
rmSync(dataDir, { recursive: true, force: true });

if (!healthy) {
  console.error(
    `verify-packaged-boot: /api/health did not return 200 within ${HEALTH_TIMEOUT_MS}ms (port ${port})`,
  );
  const err = tail(stderrChunks);
  const out = tail(stdoutChunks);
  if (out) console.error(out);
  if (err) console.error(err);
  process.exit(1);
}

const elapsed = Date.now() - started;
console.log(`verify-packaged-boot: health OK in ${elapsed}ms (port ${port})`);
