import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Agent, fetch as fetchIpv4 } from "undici";

import { saveDiskSpaceSettings } from "../settings/disk-space-settings.ts";
import { saveMatchSettings } from "../settings/match-settings.ts";
import { saveRuntimeSettings } from "../settings/runtime-settings.ts";
import { markInitialSyncPending } from "../settings/startup-sync.ts";
import { readSetting, writeSetting } from "../settings/store.ts";
import type { QualityTier } from "../search/audio.ts";
import type { SlskdConnection, AppConfig } from "../config.ts";
import { fetchSlskdLinkStatus, type SlskdLinkStatus } from "../slskd/link.ts";

// First-launch setup. It does the three things nobody types correctly by hand: create the folders,
// generate the slskd API key, and write the .env the engine and the server read at startup.
//
// It writes only the keys Compose needs at container start. Everything else goes to the settings table,
// so it can be changed later without editing a file.

const ONBOARDING_DONE_KEY = "onboarding_done";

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
  platform: NodeJS.Platform;
};

// Where the wizard points a fresh install: the conventional folder for this platform, under the user's home.
// Windows has no "Soulseek Downloads" convention, so it uses the Music library.
const soulseekRoot = (platform: NodeJS.Platform = process.platform): string =>
  platform === "win32" ? join(homedir(), "Music", "slskd") : join(homedir(), "Soulseek Downloads", "slskd");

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
  _repoRoot: string,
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
      libraryDir:
        base.libraryDir.trim() === "" ? join(homedir(), process.platform === "win32" ? "Music" : "Soulseek Downloads", "library") : base.libraryDir,
      // What the slskd process should run as. A POSIX-only concept the Docker era needed; the native engine runs
      // as this user either way, so Windows gets a neutral default rather than a meaningless uid.
      puid: process.getuid?.() ?? 0,
      pgid: process.getgid?.() ?? 0,
    },
    platform: process.platform,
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

// A path must be absolute, or it is created relative to the app's working directory, which is not where the user
// means. Windows paths start with a drive letter or a UNC share, not a slash, so both shapes are accepted; the
// browser-side check in SetupWizard.vue mirrors this one.
const isAbsoluteDir = (value: string): boolean => isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value);

const requireAbsoluteDir = (label: string, value: string): string => {
  const trimmed = value.trim();
  if (trimmed === "") throw new Error(`${label} cannot be empty.`);
  if (!isAbsoluteDir(trimmed)) {
    throw new Error(`${label} must be a full path (starting with / on macOS, or a drive letter on Windows).`);
  }
  return trimmed;
};

// 43 URL-safe characters, inside slskd's 16 to 255 range. Random per install.
export const generateApiKey = (): string => randomBytes(32).toString("base64url");

// A .env line editor: keeps comments, ordering and unrelated keys, replaces a value in place, and appends a key
// that is not there yet.
//
// Values are written bare, never quoted. `process.loadEnvFile` does NOT strip surrounding quotes, so a quoted
// path reaches the app as `"C:\Users\me\My Music"` — quotes included — and every fs call on it fails with ENOENT.
// A Windows path is always the quoted case (it contains a backslash), so quoting it would break a fresh install
// there outright; the same bug already bit any macOS path with a space. Bare values are the format Node reads
// back verbatim, which is what the engine and the server both want.
export const setEnvValues = (text: string, values: Record<string, string>): string => {
  const pending = new Map(Object.entries(values));
  const lines = text.split(/\r?\n/).map((line) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (match === null) return line;
    const key = match[1] ?? "";
    const next = pending.get(key);
    if (next === undefined) return line;
    pending.delete(key);
    return `${key}=${next}`;
  });
  // A trailing blank line would otherwise end up above the appended keys.
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const [key, value] of pending) lines.push(`${key}=${value}`);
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

// Updates the folder paths in .env. The engine reads them when it next starts.
export type SoulseekSignInView = {
  username: string;
  passwordConfigured: boolean;
};

export type SoulseekSignInPatch = {
  username: string;
  password: string;
  confirmReplace?: boolean;
};

export const readSoulseekSignIn = (envDir: string): SoulseekSignInView => {
  const envPath = join(envDir, ".env");
  if (!existsSync(envPath)) return { username: "", passwordConfigured: false };
  const values = readEnvValues(readFileSync(envPath, "utf8"));
  const username = values.get("SLSKD_SLSK_USERNAME") ?? "";
  const password = values.get("SLSKD_SLSK_PASSWORD") ?? "";
  return { username, passwordConfigured: password.trim() !== "" };
};

export const patchSoulseekSignIn = (envDir: string, input: SoulseekSignInPatch): void => {
  if (input.username.trim() === "") throw new Error("A Soulseek username is required.");
  if (input.password === "") throw new Error("A Soulseek password is required.");

  mkdirSync(envDir, { recursive: true });
  const envPath = join(envDir, ".env");
  const previous = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const previousValues = readEnvValues(previous);
  const existingKey = previousValues.get("SLSKD_API_KEY") ?? "";

  const alreadyConfigured =
    existingKey.trim() !== "" && (previousValues.get("SLSKD_DOWNLOADS_HOST_DIR") ?? "").trim() !== "";
  const usernameChanges =
    alreadyConfigured && (previousValues.get("SLSKD_SLSK_USERNAME") ?? "") !== input.username.trim();
  if (usernameChanges && input.confirmReplace !== true) {
    throw new Error(
      "This install is already set up with a different Soulseek account. Continuing would sign out the running " +
        "connection and use the new sign-in. Confirm to replace it.",
    );
  }

  writeFileSync(
    envPath,
    setEnvValues(previous, {
      SLSKD_SLSK_USERNAME: input.username.trim(),
      SLSKD_SLSK_PASSWORD: input.password,
    }),
    { mode: 0o600 },
  );
};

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
    // Older builds quoted paths. loadEnvFile hands those quotes straight through, so strip them here as well.
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\"/g, '"');
    }
    values.set(key, value);
  }
  return values;
};

export type SetupOptions = {
  repoRoot: string;
  dataDir?: string;
  probe?: (connection: SlskdConnection) => Promise<SlskdLinkStatus>;
};

export const applySetup = async (db: DatabaseSync, input: SetupInput, options: SetupOptions): Promise<SetupResult> => {
  const downloadsDir = requireAbsoluteDir("Downloads folder", input.downloadsDir);
  const incompleteDir = requireAbsoluteDir("Incomplete folder", input.incompleteDir);
  const libraryDir = requireAbsoluteDir("Library folder", input.libraryDir);
  if (input.soulseekUsername.trim() === "") throw new Error("A Soulseek username is required.");
  if (input.soulseekPassword === "") throw new Error("A Soulseek password is required.");

  // The folders must exist before the engine can stage into them.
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
  const probe =
    options.probe ??
    ((target: SlskdConnection) => fetchSlskdLinkStatus(target, { attempts: 1, gapMs: 0, timeoutMs: 3_000 }));

  const link = await probe(connection);
  const slskdReachable = link.loggedIn;

  writeSetting(db, ONBOARDING_DONE_KEY, "1");
  const message = slskdReachable
    ? "You are connected to Soulseek. One restart and you are ready to go."
    : "Saved. Fully quit darksoulseek and open it again so Soulseek picks up your sign-in.";
  return { ok: true, slskdReachable, message, envPath };
};

// Used by the Settings screen to re-check an existing install after the user fixes the router.
export const checkSlskdHealth = async (connection: SlskdConnection | null): Promise<SlskdLinkStatus> => {
  if (connection === null) {
    return { reachable: false, loggedIn: false, connecting: false, state: "not configured" };
  }
  return fetchSlskdLinkStatus(connection, { attempts: 1, gapMs: 0 });
};

// echoip (ifconfig.co) probes whichever public IP matches the caller's address family. Soulseek is IPv4;
// Node's default fetch often prefers IPv6, which makes a working IPv4 forward look "closed" (README: curl -4).
const ifconfigIpv4 = new Agent({ connect: { family: 4, autoSelectFamily: false } });

type PortProbeBody = { reachable?: unknown; ip?: unknown };

const portProbeReachable = (value: unknown): boolean => value === true || value === "true";

// Port forwarding is the one step no wizard can perform: it lives in the router's admin page.
// Reachability is published by an external service, so it answers for the public internet, not this LAN.
export const checkListenPort = async (port = 50300): Promise<{ reachable: boolean; detail: string }> => {
  try {
    const response = await fetchIpv4(`https://ifconfig.co/port/${port}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      dispatcher: ifconfigIpv4,
    });
    if (!response.ok) {
      return { reachable: false, detail: "The port check did not finish. Press Check again in a moment." };
    }
    const body = (await response.json()) as PortProbeBody;
    if (portProbeReachable(body.reachable)) {
      return { reachable: true, detail: `Your computer is reachable on port ${port} from the internet (IPv4).` };
    }
    const publicIp = typeof body.ip === "string" && body.ip.trim() !== "" ? body.ip.trim() : null;
    if (publicIp !== null) {
      return {
        reachable: false,
        detail: `TCP ${port} is not reachable on your public IPv4 address (${publicIp}). If you already forwarded the port, confirm this IP matches your router's WAN address and that slskd is listening (not only a LAN self-test).`,
      };
    }
    return {
      reachable: false,
      detail:
        "Not reachable from outside on IPv4 yet. That is normal until your router is set up; the steps below are the whole job.",
    };
  } catch {
    return { reachable: false, detail: "Could not run the port check. Check your internet connection, then press Check again." };
  }
};
