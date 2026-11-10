import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { slskdChildEnv, slskdRefusedFolders, SLSKD_HTTP_PORT, type SlskdEnvInput } from "../src/slskd/env.ts";

// Owns the native slskd process.
//
// slskd outlives the app on purpose: quitting darksoulseek must not stop downloads, which is what the Docker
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

export type SlskdRuntime = {
  baseUrl: string;
  binary: string;
  dataDir: string;
  pidFile: string;
  logFile: string;
};

export const slskdRuntime = (resourcesDir: string, appDataDir: string): SlskdRuntime => ({
  baseUrl: `http://127.0.0.1:${SLSKD_HTTP_PORT}`,
  binary: join(resourcesDir, "slskd", "slskd"),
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
    try {
      // SIGTERM lets slskd flush its transfer database; SIGKILL would lose in-flight state.
      process.kill(pid, "SIGTERM");
    } catch {
      // Gone between the check and the signal.
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && isAlive(pid)) await pause(100);
  }
  clearPid(runtime.pidFile);
};

export const startSlskd = async (runtime: SlskdRuntime, env: SlskdEnvInput): Promise<SlskdStartResult> => {
  if (await isSlskdRunning(runtime)) {
    const pid = readPid(runtime.pidFile);
    return { kind: "running", pid: pid ?? 0, reattached: true };
  }
  if (!existsSync(runtime.binary)) {
    return { kind: "failed", message: `slskd is missing from the app bundle (${runtime.binary}).` };
  }
  chmodSync(runtime.binary, 0o755);
  mkdirSync(runtime.dataDir, { recursive: true });

  const log = openSync(runtime.logFile, "a");
  // --app-dir puts slskd's own state (searches, transfers, share cache) where the container kept it.
  const child: ChildProcess = spawn(runtime.binary, ["--app-dir", runtime.dataDir], {
    detached: true,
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
