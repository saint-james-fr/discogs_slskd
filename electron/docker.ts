import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { composeDir, composeProject, dataDir, envFile } from "./paths.ts";

// The Redis container. slskd is a native binary spawned by electron/slskd.ts; the compose file keeps it behind a
// profile purely as a rollback. An update restarts Redis in place and never removes its volume, because the Redis
// stream and the download clocks are state, not cache.

export type ComposeResult = { ok: boolean; output: string };

// macOS starts a double-clicked app with launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin), not the shell's, so a
// `docker` that works in Terminal is invisible here. Docker Desktop writes its CLI to /usr/local/bin on Intel
// and /opt/homebrew/bin with Homebrew, and keeps a copy inside the app bundle when the privileged symlink step
// was declined. Appending the directories that really hold a docker binary makes execFile behave like Terminal.
const DOCKER_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  join(homedir(), ".docker", "bin"),
  "/Applications/Docker.app/Contents/Resources/bin",
  join(homedir(), "Applications", "Docker.app", "Contents", "Resources", "bin"),
];

export const ensureDockerOnPath = (dirs: string[] = DOCKER_BIN_DIRS): string[] => {
  const current = process.env.PATH ?? "";
  const known = new Set(current.split(":"));
  const missing = dirs.filter((dir) => !known.has(dir) && existsSync(join(dir, "docker")));
  if (missing.length === 0) return [];
  // Appended, not prepended: a PATH the user already set keeps its order, Docker is only an addition.
  process.env.PATH = [...current.split(":").filter((entry) => entry !== ""), ...missing].join(":");
  return missing;
};

const run = (args: string[]): Promise<ComposeResult> =>
  new Promise((resolve) => {
    execFile(
      "docker",
      ["compose", "--project-name", composeProject, "--env-file", envFile(), ...args],
      { cwd: composeDir(), timeout: 180_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, SLSKD_STATE_HOST_DIR: join(dataDir(), "data", "slskd"), SLSKD_ENV_FILE: envFile() } },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim();
        resolve({ ok: error === null, output: output === "" && error !== null ? error.message : output });
      },
    );
  });

// True when Docker answers at all. A stopped daemon is the one failure worth telling the user about before
// they type a Soulseek password.
export const dockerAvailable = (): Promise<boolean> =>
  new Promise((resolve) => {
    execFile("docker", ["info"], { timeout: 10_000 }, (error) => resolve(error === null));
  });

// --remove-orphans clears containers left behind by a renamed service. No -v: volumes survive.
// slskd is behind the docker-slskd profile, so this starts Redis only; the native engine is spawned separately.
export const startStack = (): Promise<ComposeResult> => run(["up", "-d", "--remove-orphans"]);

// Only Redis is required now. slskd running as a container is the deliberate rollback, not the default, so it must
// not be part of this check — a rollback install would otherwise look "not running" on every launch.
const stackServices = ["redis"] as const;

// Skips a slow `compose up` on every launch when the stack is already running.
export const stackIsRunning = (): Promise<boolean> =>
  new Promise((resolve) => {
    execFile(
      "docker",
      [
        "compose",
        "--project-name",
        composeProject,
        "--env-file",
        envFile(),
        "ps",
        "--status",
        "running",
        "--format",
        "{{.Service}}",
      ],
      { cwd: composeDir(), timeout: 10_000, env: { ...process.env, SLSKD_STATE_HOST_DIR: join(dataDir(), "data", "slskd"), SLSKD_ENV_FILE: envFile() } },
      (error, stdout) => {
        if (error !== null) {
          resolve(false);
          return;
        }
        const running = new Set(
          stdout
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== ""),
        );
        resolve(stackServices.every((name) => running.has(name)));
      },
    );
  });

export const stopStack = (): Promise<ComposeResult> => run(["stop"]);
