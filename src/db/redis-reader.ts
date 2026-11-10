import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { RawRedisKeys } from "./redis-migration.ts";

// Reads the last Redis state an older install left behind. Runs once, before the container is stopped.
//
// `redis-cli` is used through `docker exec` rather than an npm client so this one-shot upgrade path does not keep a
// Redis client as a dependency of the running app. Every command costs a process spawn (~12 ms measured), so the keys
// are read in ONE exec with a Lua script: 9,928 individual HGETALLs took over two minutes and blew the boot budget.

const CONTAINER = "darksoulseek-redis-1";

// A packaged app is launched by launchd with PATH=/usr/bin:/bin:/usr/sbin:/sbin, which holds no Homebrew and no
// Docker Desktop, so a `docker` that works in Terminal is invisible here. Appended, not prepended: a PATH the user
// set keeps its order. Missing on a machine without Docker, which is the normal case now.
const DOCKER_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  join(homedir(), ".docker", "bin"),
  "/Applications/Docker.app/Contents/Resources/bin",
];

export const ensureDockerOnPath = (dirs: string[] = DOCKER_BIN_DIRS): void => {
  const current = process.env.PATH ?? "";
  const known = new Set(current.split(":"));
  const missing = dirs.filter((dir) => !known.has(dir) && existsSync(join(dir, "docker")));
  if (missing.length === 0) return;
  process.env.PATH = [...current.split(":").filter((entry) => entry !== ""), ...missing].join(":");
};

// Returns every download:* hash and every peer skip, as a flat list of "kind|id|field|value" lines. A tiny Lua
// script beats thousands of round trips, and needs no redis client in the bundle.
//
// HGETALL returns a flat [field, value, field, value, ...] array, so it must be walked with ipairs in steps of two.
// Using pairs() there yields the array INDICES, which silently produces field "1", value "batchId".
const DUMP_SCRIPT = `
local out = {}
for _, key in ipairs(redis.call('KEYS', 'download:*')) do
  local id = string.sub(key, 10)
  local flat = redis.call('HGETALL', key)
  for i = 1, #flat, 2 do
    out[#out+1] = 't|' .. id .. '|' .. tostring(flat[i]) .. '|' .. tostring(flat[i+1])
  end
end
for _, user in ipairs(redis.call('SMEMBERS', 'peer-skips')) do
  local flat = redis.call('HGETALL', 'peer-skip:' .. user)
  for i = 1, #flat, 2 do
    out[#out+1] = 's|' .. user .. '|' .. tostring(flat[i]) .. '|' .. tostring(flat[i+1])
  end
end
return out
`;

const exec = (args: string[], timeoutMs = 60_000): Promise<{ ok: boolean; output: string }> =>
  new Promise((resolve) => {
    ensureDockerOnPath();
    execFile("docker", args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: error === null, output: `${stdout}${stderr}`.trim() });
    });
  });

export const readRedisState = async (): Promise<RawRedisKeys | null> => {
  // One exec does everything: a stopped container or an absent daemon fails here and means "nothing to copy".
  const result = await exec(["exec", CONTAINER, "redis-cli", "-n", "0", "--no-raw", "EVAL", DUMP_SCRIPT, "0"]);
  if (!result.ok || result.output === "") return null;

  const telemetry = new Map<number, Record<string, string>>();
  const skips = new Map<string, Record<string, string>>();
  // redis-cli prints one numbered, quoted element per line: `   1) "t|8005|batchId|abc"`.
  for (const line of result.output.split(/\r?\n/)) {
    const match = /^\s*\d+\)\s*"(.+)"$/.exec(line);
    if (match === null) continue;
    const parts = (match[1] ?? "").split("|");
    if (parts.length !== 4) continue;
    const [kind, id, field, value] = parts as [string, string, string, string];
    if (kind === "t") {
      const downloadId = Number(id);
      if (!Number.isInteger(downloadId)) continue;
      const fields = telemetry.get(downloadId) ?? {};
      fields[field] = value;
      telemetry.set(downloadId, fields);
    } else if (kind === "s") {
      const fields = skips.get(id) ?? {};
      fields[field] = value;
      skips.set(id, fields);
    }
  }

  return {
    telemetry: [...telemetry].map(([downloadId, fields]) => ({ downloadId, fields })),
    skips: [...skips].map(([username, fields]) => ({ username, fields })),
  };
};

// Leaves the container and its volume in place: that is what makes a rollback possible.
export const stopRedisContainer = async (): Promise<{ ok: boolean; output: string }> =>
  exec(["stop", CONTAINER], 60_000);
