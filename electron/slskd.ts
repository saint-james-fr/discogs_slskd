import { execFile, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { slskdChildEnv, slskdRefusedFolders, SLSKD_HTTP_PORT, type SlskdEnvInput } from "../src/slskd/env.ts";

const execFileAsync = promisify(execFile);

// Owns the native slskd process.
//
// slskd outlives the app on purpose: quitting darksoulseek must not stop downloads, which is what the old
// container did before it. So the child is spawned detached, in its own process group, with its output going to a
// log file rather than a pipe — a pipe would keep the parent alive and die with it. On the next launch we
// reattach to the running process instead of starting a second one, because two slskd instances would fight over
// port 5030 and over the same data directory.

export const SLSKD_PID_FILE = ".slskd.pid";
const START_ATTEMPTS = 40;
const START_GAP_MS = 500;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const readPid = (pidFile: string): number | null => {
  try {
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
};

const clearPid = (pidFile: string): void => {
  try {
    unlinkSync(pidFile);
  } catch {
    // Already gone.
  }
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// A pid file can survive a reboot onto a different process. Confirming slskd answers on the API is the only
// reliable proof the pid is still ours: a recycled pid answering our health probe is not a realistic collision.
const answersHealth = async (url: string, timeoutMs = 1_500): Promise<boolean> => {
  try {
    const response = await fetch(`${url}/api/v0/server`, { signal: AbortSignal.timeout(timeoutMs) });
    // 401 means something slskd-shaped is listening but the key does not match: still ours to manage.
    return response.ok || response.status === 401 || response.status === 403;
  } catch {
    return false;
  }
};

export type SoulseekLinkState = {
  reachable: boolean;
  loggedIn: boolean;
  connecting: boolean;
  state: string;
};

// Same contract as src/slskd/link.ts, for the Electron watchdog (no SlskdClient in main).
export const readSoulseekLink = async (
  baseUrl: string,
  apiKey: string,
  timeoutMs = 3_000,
  fetchFn: typeof fetch = fetch,
): Promise<SoulseekLinkState> => {
  try {
    const response = await fetchFn(`${baseUrl.replace(/\/$/, "")}/api/v0/server`, {
      headers: { "X-API-Key": apiKey },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return { reachable: false, loggedIn: false, connecting: false, state: `http-${response.status}` };
    }
    const body = (await response.json()) as {
      isConnected?: boolean;
      isLoggedIn?: boolean;
      isLoggingIn?: boolean;
      isConnecting?: boolean;
      isTransitioning?: boolean;
      state?: string;
    };
    const state = body.state ?? "unknown";
    const loggedIn = body.isConnected === true && body.isLoggedIn === true;
    const connecting =
      body.isLoggingIn === true ||
      body.isConnecting === true ||
      (body.isTransitioning === true && state !== "Disconnecting" && !loggedIn);
    return { reachable: true, loggedIn, connecting, state };
  } catch {
    return { reachable: false, loggedIn: false, connecting: false, state: "unreachable" };
  }
};

// Which pid is listening on a port. macOS has lsof; Windows has Get-NetTCPConnection. Either can be absent, and
// returning [] there means "no extra pid to kill", never "the port is free".
const listenersOnPort = async (port: number): Promise<number[]> => {
  try {
    const { stdout } =
      process.platform === "win32"
        ? await execFileAsync(
            "powershell.exe",
            [
              "-NoProfile",
              "-Command",
              `Get-NetTCPConnection -State Listen -LocalPort ${String(port)} -ErrorAction SilentlyContinue` +
                " | Select-Object -ExpandProperty OwningProcess",
            ],
            { timeout: 5_000 },
          )
        : await execFileAsync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], { timeout: 5_000 });
    return stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    return [];
  }
};

// Asks a process to exit, then insists. Windows has no SIGTERM: Node terminates the process immediately for any
// signal, so there is nothing to escalate from and slskd's own shutdown is a kill either way. On macOS and Linux
// the two steps are distinct: SIGTERM lets slskd flush its transfer database, SIGKILL is the fallback.
const signalTerm = (pid: number): void => {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Gone between the check and the signal.
  }
};

const signalKill = (pid: number): void => {
  try {
    // taskkill is what Windows answers a "force" with; SIGKILL is mapped onto it by Node, but not for /T.
    process.kill(pid, "SIGKILL");
  } catch {
    // Gone between the check and the signal.
  }
};

// Stops slskd from the pid file, then anything still listening on the HTTP port (stale pid after a failed spawn).
export const stopSlskdListener = async (runtime: SlskdRuntime): Promise<void> => {
  await stopSlskd(runtime);
  if (!(await answersHealth(runtime.baseUrl))) return;
  const extra = (await listenersOnPort(SLSKD_HTTP_PORT)).filter((pid) => pid !== process.pid);
  for (const pid of extra) signalTerm(pid);
  let deadline = Date.now() + 5_000;
  while (Date.now() < deadline && (await answersHealth(runtime.baseUrl))) {
    await pause(100);
  }
  // Still answering: on POSIX escalate; on Windows SIGTERM already was the kill.
  if (await answersHealth(runtime.baseUrl)) {
    for (const pid of extra) signalKill(pid);
    deadline = Date.now() + 3_000;
    while (Date.now() < deadline && (await answersHealth(runtime.baseUrl))) {
      await pause(100);
    }
  }
  clearPid(runtime.pidFile);
};

export type SlskdRuntime = {
  baseUrl: string;
  binary: string;
  dataDir: string;
  pidFile: string;
  logFile: string;
};

// The binary name is platform-specific: a Windows export is slskd.exe. build-electron puts the payload in
// <resources>/slskd, which electron-builder flattens from dist/slskd/<target>/ to the same folder on every
// platform, so the runtime only has to know the file name.
const SLSKD_BINARY = process.platform === "win32" ? "slskd.exe" : "slskd";

export const slskdRuntime = (resourcesDir: string, appDataDir: string): SlskdRuntime => ({
  baseUrl: `http://127.0.0.1:${SLSKD_HTTP_PORT}`,
  binary: join(resourcesDir, "slskd", SLSKD_BINARY),
  dataDir: join(appDataDir, "data", "slskd"),
  pidFile: join(appDataDir, SLSKD_PID_FILE),
  logFile: join(appDataDir, "slskd.log"),
});

export type SlskdStartResult =
  | { kind: "running"; pid: number; reattached: boolean }
  | { kind: "refused_folders"; folders: string[]; pid: number | null }
  | { kind: "failed"; message: string };

export const isSlskdRunning = async (runtime: SlskdRuntime): Promise<boolean> => {
  const pid = readPid(runtime.pidFile);
  if (pid !== null && isAlive(pid) && (await answersHealth(runtime.baseUrl))) return true;
  // A stale pid file is worse than none: it makes the next start think a process exists.
  if (pid !== null && !isAlive(pid)) clearPid(runtime.pidFile);
  return false;
};

export const stopSlskd = async (runtime: SlskdRuntime, timeoutMs = 5_000): Promise<void> => {
  const pid = readPid(runtime.pidFile);
  if (pid === null) return;
  if (isAlive(pid)) {
    // SIGTERM lets slskd flush its transfer database; SIGKILL would lose in-flight state. Windows has no SIGTERM,
    // so the process is terminated outright there and the deadline just confirms it left.
    signalTerm(pid);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && isAlive(pid)) await pause(100);
    if (isAlive(pid)) signalKill(pid);
  }
  clearPid(runtime.pidFile);
};

export const startSlskd = async (runtime: SlskdRuntime, env: SlskdEnvInput): Promise<SlskdStartResult> => {
  if (await isSlskdRunning(runtime)) {
    const pid = readPid(runtime.pidFile);
    return { kind: "running", pid: pid ?? 0, reattached: true };
  }
  // A failed spawn can leave a live orphan on 5030 while the pid file points at a dead child; the next start then
  // hits "address already in use" and Soulseek stays wedged in Disconnecting.
  if (await answersHealth(runtime.baseUrl)) {
    await stopSlskdListener(runtime);
  }
  if (!existsSync(runtime.binary)) {
    return { kind: "failed", message: `slskd is missing from the app bundle (${runtime.binary}).` };
  }
  // The execute bit is a POSIX concept; Windows files carry no mode and chmod there throws EPERM. The bit is
  // only needed on a fresh extract, and a packaged resource already has it.
  if (process.platform !== "win32") chmodSync(runtime.binary, 0o755);
  mkdirSync(runtime.dataDir, { recursive: true });

  const log = openSync(runtime.logFile, "a");
  // --app-dir puts slskd's own state (searches, transfers, share cache) where the container kept it.
  const child: ChildProcess = spawn(runtime.binary, ["--app-dir", runtime.dataDir], {
    // Windows has no process groups: `detached` there only decides whether a console window opens, and a log file
    // plus a visible console means a black window sits on the user's desktop for the whole session. POSIX keeps
    // it, so quitting the app does not take the engine down with it.
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: slskdChildEnv(env),
  });
  if (child.pid === undefined) {
    return { kind: "failed", message: "slskd could not be started." };
  }
  // Detached from the parent's lifetime: quitting darksoulseek must not stop downloads.
  child.unref();
  writeFileSync(runtime.pidFile, String(child.pid), "utf8");

  // slskd logs in to Soulseek before it serves HTTP. Poll rather than guess a delay.
  for (let attempt = 0; attempt < START_ATTEMPTS; attempt += 1) {
    await pause(START_GAP_MS);
    if (await answersHealth(runtime.baseUrl)) {
      return { kind: "running", pid: child.pid, reattached: false };
    }
    if (!isAlive(child.pid)) {
      const folders = readRefusedFolders(runtime.logFile);
      clearPid(runtime.pidFile);
      if (folders.length > 0) return { kind: "refused_folders", folders, pid: null };
      return { kind: "failed", message: `slskd stopped while starting. See ${runtime.logFile}.` };
    }
  }
  // Still running but not answering: leave it up (it may still be catching up) and report the timeout.
  return { kind: "failed", message: `slskd did not answer on ${runtime.baseUrl} in time. See ${runtime.logFile}.` };
};

// slskd's own words for a folder it may not write to, read back from the log it wrote them to.
const readRefusedFolders = (logFile: string): string[] => {
  try {
    return slskdRefusedFolders(readFileSync(logFile, "utf8"));
  } catch {
    return [];
  }
};
