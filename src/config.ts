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

const requireEnv = (env: NodeJS.ProcessEnv, name: string): string => {
  const value = env[name]?.trim() ?? "";
  if (value === "") {
    throw new Error(`${name} is required when SLSKD_API_KEY is set`);
  }
  return value;
};

// Where Redis listens. The fallback is the port docker-compose.yml publishes, because a fresh clone has
// no .env yet: the setup wizard writes one, and the app has to be running to serve that wizard.
const DEFAULT_REDIS_URL = "redis://localhost:6380";

// The live-update event stream lives in Redis. A missing URL is not fatal: the client retries, and an
// outage pauses the clocks rather than failing requests.
export const requireRedisUrl = (env: NodeJS.ProcessEnv): string =>
  env["REDIS_URL"]?.trim() || DEFAULT_REDIS_URL;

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
    searchConcurrency: readPositiveInt(env["SEARCH_CONCURRENCY"], 2, "SEARCH_CONCURRENCY"),
    // Idle window sent to slskd, in ms (it ends a search after this long with no new responses). The app's
    // hard deadline for a search is twice this plus 10 s, to allow for the queue before the window starts.
    searchTimeoutMs: readPositiveInt(env["SEARCH_TIMEOUT_MS"], 15_000, "SEARCH_TIMEOUT_MS"),
    slskd: slskdEnabled ? { baseUrl: env["SLSKD_URL"] ?? "http://127.0.0.1:5030", apiKey } : null,
    downloadsDir: slskdEnabled ? requireEnv(env, "SLSKD_DOWNLOADS_HOST_DIR") : (env["SLSKD_DOWNLOADS_HOST_DIR"] ?? ""),
    incompleteDir: slskdEnabled ? requireEnv(env, "SLSKD_INCOMPLETE_HOST_DIR") : (env["SLSKD_INCOMPLETE_HOST_DIR"] ?? ""),
    // Not required: the setup wizard keeps this one in the database, not in .env, so a fresh install has no
    // value here yet. seedRuntimeSettings stores it on first boot, and Settings can change it later.
    libraryDir: env["LIBRARY_DIR"]?.trim() ?? "",
    discogs: discogsEnabled ? { username: discogsUsername, token: discogsToken } : null,
  };
};
