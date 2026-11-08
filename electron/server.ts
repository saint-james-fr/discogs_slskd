import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";

import { appPort, dataDir, resourcesDir, serverEntry, serverPidFile, webDir } from "./paths.ts";

// Owns the API child process. The window can be closed without stopping it: batches and downloads are work
// the user asked for, and they live server-side.

let child: ChildProcess | null = null;

const readPid = (): number | null => {
  try {
    const raw = readFileSync(serverPidFile(), "utf8").trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
};

const writePid = (pid: number): void => {
  writeFileSync(serverPidFile(), String(pid), "utf8");
};

const clearPid = (): void => {
  try {
    unlinkSync(serverPidFile());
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

// A crash leaves the pid file behind. Killing a stale pid that now belongs to another process would be a
// disaster, so only a pid we still recognise as ours is signalled.
const killStale = (): void => {
  const pid = readPid();
  if (pid === null) return;
  if (isAlive(pid)) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Gone between the check and the signal.
    }
  }
  clearPid();
};

export const startServer = (): void => {
  killStale();
  const web = webDir();
  child = spawn(process.execPath, [serverEntry()], {
    // Electron's own binary runs the server with ELECTRON_RUN_AS_NODE, so there is one runtime to ship.
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      DARKSOULSEEK_DATA: dataDir(),
      DARKSOULSEEK_RESOURCES: resourcesDir(),
      DARKSOULSEEK_WEB: web,
      APP_PORT: String(appPort),
      NODE_ENV: "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (child.pid !== undefined) writePid(child.pid);
  child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(`[server] ${chunk.toString()}`));
  child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(`[server] ${chunk.toString()}`));
  child.on("exit", () => {
    clearPid();
    child = null;
  });
};

export const stopServer = (): void => {
  const pid = child?.pid ?? readPid();
  child = null;
  if (pid === undefined || pid === null) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Already exited.
  }
  clearPid();
};

export const isServerRunning = (): boolean => {
  if (child !== null) return true;
  const pid = readPid();
  return pid !== null && isAlive(pid);
};

export const waitForHealth = async (url: string, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
};
