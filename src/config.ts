import { isAbsolute, join } from "node:path";

import { dataDir } from "./paths.ts";

export type SlskdConnection = {
  baseUrl: string;
  apiKey: string;
};

// A Discogs personal access token. Read-only, and enough for the collection endpoint.
export type DiscogsConnection = {
  username: string;
  token: string;
};

// Soulseek and slskd rate-limit above this; the batch runner slot count is not user-tunable.
export const SEARCH_CONCURRENCY = 2 as const;

export type AppConfig = {
  host: string;
  port: number;
  dbPath: string;
  batchSize: number;
  searchConcurrency: number;
  searchTimeoutMs: number;
  // Null when SLSKD_API_KEY is not set. Search and download endpoints then respond 503.
  slskd: SlskdConnection | null;
  // Where slskd writes finished files on this machine (SLSKD_DOWNLOADS_HOST_DIR).
  downloadsDir: string;
  // Where slskd keeps unfinished files on this machine (SLSKD_INCOMPLETE_HOST_DIR). A cancelled transfer's
  // partial file is removed from <incompleteDir>/<username>/.
  incompleteDir: string;
  // Finished albums are moved to libraryDir/"Artist - Title".
  libraryDir: string;
  // Null unless both DISCOGS_USERNAME and DISCOGS_TOKEN are set. Enrichment and sync then respond 503.
  discogs: DiscogsConnection | null;
};

const readPositiveInt = (value: string | undefined, fallback: number, name: string): number => {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  }
  return parsed;
};

// A value coming from .env. Older builds wrote quoted paths, and `process.loadEnvFile` passes the quotes through
// unchanged, so they are stripped here: a path must never reach an fs call with a leading `"`.
const readEnv = (env: NodeJS.ProcessEnv, name: string): string => {
  const raw = env[name]?.trim() ?? "";
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1).replace(/\\"/g, '"');
  return raw;
};

const requireEnv = (env: NodeJS.ProcessEnv, name: string): string => {
  const value = readEnv(env, name);
  if (value === "") {
    throw new Error(`${name} is required when SLSKD_API_KEY is set`);
  }
  return value;
};

export const loadConfig = (env: NodeJS.ProcessEnv): AppConfig => {
  const apiKey = env["SLSKD_API_KEY"]?.trim() ?? "";
  const slskdEnabled = apiKey !== "";
  // Both are needed: a token alone cannot say whose collection to read.
  const discogsUsername = env["DISCOGS_USERNAME"]?.trim() ?? "";
  const discogsToken = env["DISCOGS_TOKEN"]?.trim() ?? "";
  const discogsEnabled = discogsUsername !== "" && discogsToken !== "";
  /**
   * Where the SQLite file lives. A relative DB_PATH is resolved against the data directory, never the working
   * directory: a packaged app's cwd is wherever the Finder launched it from.
   */
  const dbPath = (): string => {
    const configured = env["DB_PATH"]?.trim() ?? "";
    if (configured === "") return join(dataDir(env), "app.db");
    return isAbsolute(configured) ? configured : join(dataDir(env), configured);
  };

  return {
    host: env["APP_HOST"] ?? "127.0.0.1",
    port: readPositiveInt(env["APP_PORT"], 3000, "APP_PORT"),
    // Relative to the data directory, so a packaged app never writes next to its bundle.
    dbPath: dbPath(),
    batchSize: readPositiveInt(env["BATCH_SIZE"], 25, "BATCH_SIZE"),
    searchConcurrency: SEARCH_CONCURRENCY,
    // Idle window sent to slskd, in ms (it ends a search after this long with no new responses). The app's
    // hard deadline for a search is twice this plus 10 s, to allow for the queue before the window starts.
    searchTimeoutMs: readPositiveInt(env["SEARCH_TIMEOUT_MS"], 15_000, "SEARCH_TIMEOUT_MS"),
    slskd: slskdEnabled ? { baseUrl: env["SLSKD_URL"] ?? "http://127.0.0.1:5030", apiKey } : null,
    downloadsDir: slskdEnabled ? requireEnv(env, "SLSKD_DOWNLOADS_HOST_DIR") : readEnv(env, "SLSKD_DOWNLOADS_HOST_DIR"),
    incompleteDir: slskdEnabled ? requireEnv(env, "SLSKD_INCOMPLETE_HOST_DIR") : readEnv(env, "SLSKD_INCOMPLETE_HOST_DIR"),
    // Not required: the setup wizard keeps this one in the database, not in .env, so a fresh install has no
    // value here yet. seedRuntimeSettings stores it on first boot, and Settings can change it later.
    libraryDir: readEnv(env, "LIBRARY_DIR"),
    discogs: discogsEnabled ? { username: discogsUsername, token: discogsToken } : null,
  };
};
