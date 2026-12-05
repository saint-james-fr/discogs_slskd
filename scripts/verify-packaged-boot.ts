/**
 * Packaged smoke: launch the built `.app` and prove it starts.
 *
 * There is no HTTP server to poll — a Tauri window talking IPC — so "it booted" is checked differently:
 * the app is started against a scratch data directory, and the run is judged by whether it opens its store and writes
 * its log. A window that crashed on a missing migration, an unreachable sidecar or a panicking setup never gets that
 * far.
 *
 * What this deliberately does not do: log in to Soulseek. The bundled slskd is started by the app (that is the
 * sidecar's job), but with a scratch data directory it has no account to use, which the app reports as a state rather
 * than a failure of this check.
 *
 * Run: node scripts/verify-packaged-boot.ts <path-to-.app>
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BOOT_TIMEOUT_MS = 25_000;
const POLL_MS = 250;

const fail = (message: string): never => {
  console.error(`verify-packaged-boot: ${message}`);
  process.exit(1);
};

const appPath = process.argv[2];
if (appPath === undefined) {
  fail("usage: verify-packaged-boot.ts <path-to-.app>");
}

const resolved = resolve(appPath);
const binary = join(resolved, "Contents", "MacOS", "darksoulseek");
if (!existsSync(binary)) {
  fail(`no binary at ${binary}`);
}

// The sidecar is the one resource the app cannot run without: the engine is what searches and downloads.
const sidecar = join(resolved, "Contents", "Resources", "slskd", "slskd");
if (!existsSync(sidecar)) {
  fail(`the slskd sidecar is missing at ${sidecar}`);
}
// slskd resolves wwwroot next to its binary (ContentPath) and refuses to start without it.
const sidecarWeb = join(resolved, "Contents", "Resources", "slskd", "wwwroot");
if (!existsSync(sidecarWeb)) {
  fail(`the slskd web assets are missing at ${sidecarWeb}`);
}
const bundledFfmpeg = join(resolved, "Contents", "Resources", "ffmpeg", "ffmpeg");
if (!existsSync(bundledFfmpeg)) {
  fail(`the bundled ffmpeg is missing at ${bundledFfmpeg}`);
}

// A scratch data directory, so the smoke never reads or writes the user's real library or store.
const dataDir = mkdtempSync(join(tmpdir(), "dss-boot-"));
const child = spawn(binary, [], {
  env: { ...process.env, DSS_DATA_DIR: dataDir },
  stdio: ["ignore", "pipe", "pipe"],
});

let output = "";
child.stdout.on("data", (chunk: Buffer) => {
  output += chunk.toString();
});
child.stderr.on("data", (chunk: Buffer) => {
  output += chunk.toString();
});

let exitCode: number | null = null;
child.on("exit", (code) => {
  exitCode = code ?? 0;
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const storeOpened = () => existsSync(join(dataDir, "app.db"));

const deadline = Date.now() + BOOT_TIMEOUT_MS;
let booted = false;
while (Date.now() < deadline && exitCode === null) {
  if (storeOpened()) {
    booted = true;
    break;
  }
  await sleep(POLL_MS);
}

// Whatever happened, the app is asked to quit so no window is left behind for the next run.
if (exitCode === null) {
  child.kill("SIGTERM");
  await sleep(1_000);
  if (exitCode === null) {
    child.kill("SIGKILL");
  }
}

const logPath = join(dataDir, "darksoulseek.log");
const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
rmSync(dataDir, { recursive: true, force: true });

if (!booted) {
  fail(
    `the app did not open its store within ${BOOT_TIMEOUT_MS / 1_000}s ` +
      `(exit ${String(exitCode)}):\n${output}\n${log}`,
  );
}

console.log("verify-packaged-boot: the app started and opened its store");
