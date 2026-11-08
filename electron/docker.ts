import { execFile } from "node:child_process";
import { join } from "node:path";

import { composeDir, composeProject, dataDir, envFile } from "./paths.ts";

// The slskd and Redis containers. An update restarts them in place; it never removes their volumes, because
// the Redis stream and the download clocks are state, not cache.

export type ComposeResult = { ok: boolean; output: string };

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
export const startStack = (): Promise<ComposeResult> => run(["up", "-d", "--remove-orphans"]);

export const stopStack = (): Promise<ComposeResult> => run(["stop"]);
