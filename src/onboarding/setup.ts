import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { saveDiskSpaceSettings } from "../settings/disk-space-settings.ts";
import { saveMatchSettings } from "../settings/match-settings.ts";
import { saveRuntimeSettings } from "../settings/runtime-settings.ts";
import { markInitialSyncPending } from "../settings/startup-sync.ts";
import { readSetting, writeSetting } from "../settings/store.ts";
import type { QualityTier } from "../search/audio.ts";
import type { SlskdConnection, AppConfig } from "../config.ts";

// First-launch setup. It does the three things nobody types correctly by hand: create the folders,
// generate the slskd API key, and write the .env that Docker Compose reads before this process starts.
//
// It writes only the keys Compose needs at container start. Everything else goes to the settings table,
// so it can be changed later without editing a file.

export const ONBOARDING_DONE_KEY = "onboarding_done";

export type OnboardingState = {
  needsSetup: boolean;
  // Prefilled from HOME so the wizard is a review, not a blank form.
  defaults: {
    downloadsDir: string;
    incompleteDir: string;
    libraryDir: string;
    puid: number;
    pgid: number;
  };
  // False when this directory has no compose file, so the wizard can hide the "start containers" step.
  composeAvailable: boolean;
};

const soulseekRoot = (): string => join(homedir(), "Soulseek Downloads", "slskd");

// An install that already has a filled .env is configured, whether or not this version ever ran its wizard.
// Without this, upgrading an existing setup would be sent back through first-run and asked to retype values
// it already has, with a live slskd container behind it.
const isAlreadyConfigured = (base: AppConfig): boolean =>
  base.slskd !== null && base.downloadsDir.trim() !== "" && base.incompleteDir.trim() !== "";

export type OnboardingInput = {
  // The .env-derived config, so an existing install is recognised as configured.
  base: AppConfig;
};

export const readOnboardingState = (
  db: DatabaseSync,
  repoRoot: string,
  { base }: OnboardingInput,
): OnboardingState => {
  const flaggedDone = readSetting(db, ONBOARDING_DONE_KEY) === "1";
  return {
    // Already configured counts as done. The flag alone is not enough, and neither is .env alone: a user who
    // finished the wizard but kept an empty SLSKD_API_KEY in .env must still be asked.
    needsSetup: !flaggedDone && !isAlreadyConfigured(base),
    defaults: {
      // An existing install's real folders, so even a deliberate re-run shows what is in use.
      downloadsDir: base.downloadsDir.trim() === "" ? join(soulseekRoot(), "downloads") : base.downloadsDir,
      incompleteDir: base.incompleteDir.trim() === "" ? join(soulseekRoot(), "incomplete") : base.incompleteDir,
      libraryDir: base.libraryDir.trim() === "" ? join(homedir(), "Soulseek Downloads", "library") : base.libraryDir,
      // What the slskd container should run as, so the files it writes belong to the user running this app.
      puid: process.getuid?.() ?? 1000,
      pgid: process.getgid?.() ?? 1000,
    },
    composeAvailable: existsSync(join(repoRoot, "docker-compose.yml")),
  };
};

export type SetupInput = {
  downloadsDir: string;
  incompleteDir: string;
  libraryDir: string;
  soulseekUsername: string;
  soulseekPassword: string;
  // Optional: the app runs without them, with enrichment and sync disabled.
  discogs: { username: string; token: string } | null;
  // Preferences chosen in the wizard's last step. All optional: the defaults are what a first install wants.
  preferences?: SetupPreferences;
  startContainers: boolean;
  // Required to overwrite an install that already has a different Soulseek account in .env.
  confirmReplace?: boolean;
};

export type SetupPreferences = {
  // Worst quality worth downloading. Null means anything.
  floorTier?: QualityTier | null;
  // Bring the Discogs collection in at the first launch after setup. A one-shot, not a standing policy:
  // afterwards the collection is updated from Settings, when the user asks.
  syncDiscogsNow?: boolean;
  // Gigabytes that must stay free before a download starts. The wizard prefills the default.
  minFreeDiskGb?: number;
};

export type SetupResult = {
  ok: boolean;
  // True when slskd answered with the key the wizard generated. False when the containers are not up yet.
  slskdReachable: boolean;
  // Shown to the user. A failed step names what to do next rather than only what went wrong.
  message: string;
  // Where the API key is kept. Never the key itself: the browser has no use for it.
  envPath: string;
};

const requireAbsoluteDir = (label: string, value: string): string => {
  const trimmed = value.trim();
  if (trimmed === "") throw new Error(`${label} cannot be empty.`);
  if (!isAbsolute(trimmed)) throw new Error(`${label} must be a full path starting with /.`);
  return trimmed;
};

// 43 URL-safe characters, inside slskd's 16 to 255 range. Random per install.
export const generateApiKey = (): string => randomBytes(32).toString("base64url");

// A .env line editor: keeps comments, ordering and unrelated keys, replaces a value in place,
// and appends a key that is not there yet. Values are quoted when they contain characters a
// shell-style parser would otherwise eat (the default paths contain spaces).
const formatEnvValue = (value: string): string =>
  /\s|["'#$\\]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;

export const setEnvValues = (text: string, values: Record<string, string>): string => {
  const pending = new Map(Object.entries(values));
  const lines = text.split(/\r?\n/).map((line) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (match === null) return line;
    const key = match[1] ?? "";
    const next = pending.get(key);
    if (next === undefined) return line;
    pending.delete(key);
    return `${key}=${formatEnvValue(next)}`;
  });
  // A trailing blank line would otherwise end up above the appended keys.
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const [key, value] of pending) lines.push(`${key}=${formatEnvValue(value)}`);
  return `${lines.join("\n")}\n`;
};

export const readHostDirsFromEnv = (envDir: string): { downloadsDir: string; incompleteDir: string } => {
  const envPath = join(envDir, ".env");
  if (!existsSync(envPath)) return { downloadsDir: "", incompleteDir: "" };
  const values = readEnvValues(readFileSync(envPath, "utf8"));
  return {
    downloadsDir: values.get("SLSKD_DOWNLOADS_HOST_DIR") ?? "",
    incompleteDir: values.get("SLSKD_INCOMPLETE_HOST_DIR") ?? "",
  };
};

// Updates only the slskd bind-mount folders in .env. Docker reads them at container start.
export const patchSlskdHostDirs = (
  envDir: string,
  dirs: { downloadsDir?: string; incompleteDir?: string },
): void => {
  const values: Record<string, string> = {};
  if (dirs.downloadsDir !== undefined) {
    values.SLSKD_DOWNLOADS_HOST_DIR = requireAbsoluteDir("Downloads folder", dirs.downloadsDir);
    mkdirSync(values.SLSKD_DOWNLOADS_HOST_DIR, { recursive: true });
  }
  if (dirs.incompleteDir !== undefined) {
    values.SLSKD_INCOMPLETE_HOST_DIR = requireAbsoluteDir("Incomplete folder", dirs.incompleteDir);
    mkdirSync(values.SLSKD_INCOMPLETE_HOST_DIR, { recursive: true });
  }
  if (Object.keys(values).length === 0) return;
  mkdirSync(envDir, { recursive: true });
  const envPath = join(envDir, ".env");
  const previous = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  writeFileSync(envPath, setEnvValues(previous, values), { mode: 0o600 });
};

export const readEnvValues = (text: string): Map<string, string> => {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match === null) continue;
    const key = match[1] ?? "";
    let value = (match[2] ?? "").trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    values.set(key, value);
  }
  return values;
};

const runCompose = (
  repoRoot: string,
  args: string[],
  envFile: string,
): Promise<{ ok: boolean; output: string }> =>
  new Promise((resolve) => {
    execFile(
      "docker",
      ["compose", "--env-file", envFile, ...args],
      // SLSKD_ENV_FILE is what the compose file's service-level env_file resolves, and it must be absolute:
      // relative paths there are resolved against the compose file, which in a packaged app holds no .env.
      { cwd: repoRoot, timeout: 180_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, SLSKD_ENV_FILE: envFile } },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim();
        if (error !== null) {
          resolve({ ok: false, output: output === "" ? error.message : output });
          return;
        }
        resolve({ ok: true, output });
      },
    );
  });

// Asks slskd whether it will accept the key. 200 means the container is up and logged in enough to answer.
const probeSlskd = async (connection: SlskdConnection, attempts: number, gapMs: number): Promise<boolean> => {
  const url = `${connection.baseUrl.replace(/\/$/, "")}/api/v0/server`;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { "X-API-Key": connection.apiKey },
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) return true;
    } catch {
      // The container is still starting, or Docker is not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, gapMs));
  }
  return false;
};

export type SetupOptions = {
  // Where docker-compose.yml lives: the bundle's Resources in a packaged build, the repo in dev.
  repoRoot: string;
  // Where .env is written and read. Defaults to repoRoot, which is what a contributor expects; a packaged
  // build passes the data dir so nothing is written inside the .app.
  dataDir?: string;
  // Overridable so tests do not touch Docker.
  compose?: (args: string[]) => Promise<{ ok: boolean; output: string }>;
  probe?: (connection: SlskdConnection) => Promise<boolean>;
};

export const applySetup = async (db: DatabaseSync, input: SetupInput, options: SetupOptions): Promise<SetupResult> => {
  const downloadsDir = requireAbsoluteDir("Downloads folder", input.downloadsDir);
  const incompleteDir = requireAbsoluteDir("Incomplete folder", input.incompleteDir);
  const libraryDir = requireAbsoluteDir("Library folder", input.libraryDir);
  if (input.soulseekUsername.trim() === "") throw new Error("A Soulseek username is required.");
  if (input.soulseekPassword === "") throw new Error("A Soulseek password is required.");

  // The container can only write into folders that already exist: Docker creates a missing bind
  // source as root, which then belongs to nobody.
  for (const dir of [downloadsDir, incompleteDir, libraryDir]) mkdirSync(dir, { recursive: true });

  const envDir = options.dataDir ?? options.repoRoot;
  mkdirSync(envDir, { recursive: true });
  const envPath = join(envDir, ".env");
  const previous = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const previousValues = readEnvValues(previous);
  // Re-running setup must not invalidate a key slskd is already serving. Only generate when absent.
  const existingKey = previousValues.get("SLSKD_API_KEY") ?? "";
  const apiKey = existingKey.trim() === "" ? generateApiKey() : existingKey.trim();
  const slskdUrl = "http://127.0.0.1:5030";

  // A configured install that already runs must be changed deliberately. Overwriting .env for a different
  // account or folder silently breaks the container that is running, so that needs `confirmReplace`.
  const alreadyConfigured =
    existingKey.trim() !== "" && (previousValues.get("SLSKD_DOWNLOADS_HOST_DIR") ?? "").trim() !== "";
  const changesExistingConnection =
    alreadyConfigured &&
    ((previousValues.get("SLSKD_SLSK_USERNAME") ?? "") !== input.soulseekUsername.trim() ||
      (previousValues.get("SLSKD_SLSK_PASSWORD") ?? "") !== input.soulseekPassword);
  if (changesExistingConnection && input.confirmReplace !== true) {
    throw new Error(
      "This install is already set up with a different Soulseek account. Continuing would sign out the running " +
        "connection and use the new sign-in. Confirm to replace it.",
    );
  }

  writeFileSync(
    envPath,
    setEnvValues(previous, {
      SLSKD_SLSK_USERNAME: input.soulseekUsername.trim(),
      SLSKD_SLSK_PASSWORD: input.soulseekPassword,
      SLSKD_API_KEY: apiKey,
      SLSKD_URL: slskdUrl,
      SLSKD_DOWNLOADS_HOST_DIR: downloadsDir,
      SLSKD_INCOMPLETE_HOST_DIR: incompleteDir,
      PUID: String(process.getuid?.() ?? 1000),
      PGID: String(process.getgid?.() ?? 1000),
      // State and stack name live with the rest of the app's data, so an update replaces the bundle and
      // nothing else. Both are absolute, which is what Compose needs from any working directory.
      SLSKD_STATE_HOST_DIR: join(envDir, "data", "slskd"),
      COMPOSE_PROJECT_NAME: "darksoulseek",
    }),
    { mode: 0o600 },
  );

  // Everything the app reads can live in the database from here on.
  saveRuntimeSettings(db, { libraryDir, discogs: input.discogs });
  if (input.preferences?.floorTier !== undefined) {
    saveMatchSettings(db, { floorTier: input.preferences.floorTier });
  }
  if (input.preferences?.minFreeDiskGb !== undefined) {
    saveDiskSpaceSettings(db, { minFreeGb: input.preferences.minFreeDiskGb });
  }
  if (input.preferences?.syncDiscogsNow === true) {
    // Not a sync here: the Discogs client does not exist yet in this process. The next boot reads the flag.
    markInitialSyncPending(db);
  }

  const connection: SlskdConnection = { baseUrl: slskdUrl, apiKey };
  const probe = options.probe ?? ((target: SlskdConnection) => probeSlskd(target, 20, 1_500));

  let slskdReachable = false;
  if (input.startContainers) {
    const compose = options.compose ?? ((args: string[]) => runCompose(options.repoRoot, args, envPath));
    const up = await compose(["up", "-d"]);
    if (!up.ok) {
      // Leave the setup unfinished so the wizard can be retried once Docker is running.
      return {
        ok: false,
        slskdReachable: false,
        message: "Could not get things started. Make sure Docker is running, then press Check again.",
        envPath,
      };
    }
    slskdReachable = await probe(connection);
    if (!slskdReachable) {
      // A new API key only reaches the container when it is recreated, not when Compose thinks
      // nothing changed. This is the re-run case, and it costs one recreate.
      const forced = await compose(["up", "-d", "--force-recreate", "slskd"]);
      slskdReachable = forced.ok && (await probe(connection));
    }
  }

  writeSetting(db, ONBOARDING_DONE_KEY, "1");
  // What Docker said belongs in the server log, which is where it already goes. The sentence the user reads says
  // what happened and what to do about it.
  const message = input.startContainers
    ? slskdReachable
      ? "You are connected to Soulseek. One restart and you are ready to go."
      : "Almost there \u2014 Soulseek has not answered yet. Give it a moment, then press Check again."
    : "Saved. Start Docker, then restart darksoulseek.";
  return { ok: true, slskdReachable, message, envPath };
};

// Used by the Settings screen to re-check an existing install after the user fixes Docker or the router.
export const checkSlskdHealth = async (connection: SlskdConnection | null): Promise<boolean> => {
  if (connection === null) return false;
  return probeSlskd(connection, 1, 0);
};

// Port forwarding is the one step no wizard can perform: it lives in the router's admin page.
// Reachability is published by an external service, so it answers for the public internet, not this LAN.
export const checkListenPort = async (port = 50300): Promise<{ reachable: boolean; detail: string }> => {
  try {
    const response = await fetch(`https://ifconfig.co/port/${port}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      return { reachable: false, detail: "The port check did not finish. Press Check again in a moment." };
    }
    const body = (await response.json()) as { reachable?: unknown };
    return body.reachable === true
      ? { reachable: true, detail: "Your Mac is reachable on port 50300 from the internet." }
      : {
          reachable: false,
          detail:
            "Not reachable from outside yet. That is normal until your router is set up; the steps below are the whole job.",
        };
  } catch {
    return { reachable: false, detail: "Could not run the port check. Check your internet connection, then press Check again." };
  }
};
