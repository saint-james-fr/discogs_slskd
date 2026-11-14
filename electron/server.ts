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
    // A console would flash on Windows for the server child, which has no window of its own.
    windowsHide: true,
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
  // Windows maps every signal onto TerminateProcess, so this is a kill there either way; POSIX gets the graceful
  // SIGTERM first, and waitForExit's deadline covers a process that ignores it.
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Already exited.
  }
  clearPid();
};

// True once that pid is gone, or after the timeout. Polling rather than an `exit` listener because stopServer
// clears `child` before the event could be observed: the pid is all that outlives it. Exported so the wait can be
// tested without Electron, which cannot load under vitest.
export const waitForExit = async (pid: number | null, timeoutMs: number): Promise<void> => {
  if (pid === null) return;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

export const isServerRunning = (): boolean => {
  if (child !== null) return true;
  const pid = readPid();
  return pid !== null && isAlive(pid);
};

type HealthBody = { startup?: { busy?: boolean; message?: string } };

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Polls until /api/health answers. Relays server startup messages to the splash. Returns once the API listens;
// library repairs may still be running (the in-app overlay shows those).
export const pollHealth = async (
  healthUrl: string,
  timeoutMs: number,
  onStatus?: (text: string) => void,
): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(2_000) });
      if (!response.ok) {
        onStatus?.("Starting server…");
        await pause(250);
        continue;
      }
      const body = (await response.json()) as HealthBody;
      const startupMsg = body.startup?.message?.trim();
      if (startupMsg !== undefined && startupMsg !== "") onStatus?.(startupMsg);
      else if (body.startup?.busy === true) onStatus?.("Preparing library…");
      return true;
    } catch {
      onStatus?.("Starting server…");
    }
    await pause(250);
  }
  return false;
};

// Stops and restarts the API child. Needed once, right after the wizard: the server reads .env at boot, so
// the slskd key the wizard just wrote does not exist for the running process, and no amount of reloading the
// window can fix that. The renderer asks for this through the preload bridge.
export const restartServer = async (
  url: string,
  timeoutMs = 30_000,
  onStatus?: (text: string) => void,
): Promise<boolean> => {
  // The pid is captured before stopping: it is the only handle left once `child` is cleared, and starting the
  // new process before the old one releases the port would fail to bind.
  const previous = child?.pid ?? readPid();
  stopServer();
  await waitForExit(previous, 5_000);
  startServer();
  return pollHealth(url, timeoutMs, onStatus);
};
