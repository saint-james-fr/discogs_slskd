import type { DatabaseSync } from "node:sqlite";

import type { AppConfig, DiscogsConnection } from "../config.ts";
import { repointLibraryRoot } from "../library/repoint-root.ts";
import { readSetting, writeSetting } from "./store.ts";

// Config that can change while the app runs, and that is safe to keep in the database.
//
// What stays in .env, and why:
// - APP_HOST, APP_PORT, DB_PATH: read before the database can be opened. A bad value stored in the database
//   would lock the user out of the screen that fixes it.
// - SLSKD_* and PUID/PGID: Docker Compose reads them at container start, before this process exists.
// - REDIS_URL: needed to connect before any request is served.
// Everything here reaches the app only through a service built at boot, so a change applies on restart.
// The Settings screen says so next to these fields rather than pretending otherwise.

const RUNTIME_KEYS = [
  "batch_size",
  "search_timeout_ms",
  "library_dir",
  "discogs_username",
  "discogs_token",
] as const;

export type RuntimeKey = (typeof RUNTIME_KEYS)[number];

// The effective configuration: .env values overridden by any row in the database. Structurally an
// AppConfig, so every consumer that already took an AppConfig keeps working unchanged.
export type RuntimeConfig = AppConfig;

const readPositiveInt = (value: string | null, fallback: number, name: string): number => {
  if (value === null || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  }
  return parsed;
};

const intOr = (db: DatabaseSync, key: RuntimeKey, fallback: number, name: string): number =>
  readPositiveInt(readSetting(db, key), fallback, name);

export const loadSearchTimeoutMs = (db: DatabaseSync, fallback: number): number =>
  intOr(db, "search_timeout_ms", fallback, "search_timeout_ms");

// Older builds stored this in settings; a raised value overloads slskd and spams search_error rows.
export const dropLegacySearchConcurrencySetting = (db: DatabaseSync): void => {
  db.prepare("DELETE FROM settings WHERE key = 'search_concurrency'").run();
};

export const loadRuntimeConfig = (db: DatabaseSync, base: AppConfig): RuntimeConfig => {
  const discogsUsername = readSetting(db, "discogs_username") ?? base.discogs?.username ?? "";
  const discogsToken = readSetting(db, "discogs_token") ?? base.discogs?.token ?? "";
  // Both are needed: a token alone cannot say whose collection to read.
  const discogs: DiscogsConnection | null =
    discogsUsername.trim() !== "" && discogsToken.trim() !== ""
      ? { username: discogsUsername.trim(), token: discogsToken.trim() }
      : null;
  return {
    host: base.host,
    port: base.port,
    dbPath: base.dbPath,
    batchSize: intOr(db, "batch_size", base.batchSize, "BATCH_SIZE"),
    searchConcurrency: base.searchConcurrency,
    searchTimeoutMs: intOr(db, "search_timeout_ms", base.searchTimeoutMs, "SEARCH_TIMEOUT_MS"),
    slskd: base.slskd,
    downloadsDir: base.downloadsDir,
    incompleteDir: base.incompleteDir,
    libraryDir: readSetting(db, "library_dir") ?? base.libraryDir,
    discogs,
  };
};

// Seeds the database from .env on the first boot, and never overwrites a value already stored.
// That is what makes the migration one-time: after the first run the database wins, so a stale .env
// cannot quietly undo a setting changed in the browser.
export const seedRuntimeSettings = (db: DatabaseSync, base: AppConfig): void => {
  const seed = (key: RuntimeKey, value: string | number | null): void => {
    if (value === null || String(value).trim() === "") return;
    if (readSetting(db, key) !== null) return;
    writeSetting(db, key, String(value));
  };
  dropLegacySearchConcurrencySetting(db);
  seed("batch_size", base.batchSize);
  seed("search_timeout_ms", base.searchTimeoutMs);
  seed("library_dir", base.libraryDir);
  seed("discogs_username", base.discogs?.username ?? null);
  seed("discogs_token", base.discogs?.token ?? null);
};

export type RuntimePatch = {
  batchSize?: number;
  searchTimeoutMs?: number;
  libraryDir?: string;
  // `null` clears both Discogs fields, turning enrichment and sync back off.
  discogs?: { username: string; token: string } | null;
};

const isValidInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

const stripForCompare = (path: string): string => path.replace(/\/$/, "");

// Throws on an invalid value rather than storing it, so a bad number cannot break the next search.
export const saveRuntimeSettings = (db: DatabaseSync, patch: RuntimePatch): void => {
  if (patch.batchSize !== undefined) {
    if (!isValidInt(patch.batchSize, 1, 200)) throw new Error("batchSize must be an integer from 1 to 200.");
    writeSetting(db, "batch_size", String(patch.batchSize));
  }
  if (patch.searchTimeoutMs !== undefined) {
    if (!isValidInt(patch.searchTimeoutMs, 1_000, 300_000)) {
      throw new Error("searchTimeoutMs must be from 1000 to 300000.");
    }
    writeSetting(db, "search_timeout_ms", String(patch.searchTimeoutMs));
  }
  if (patch.libraryDir !== undefined) {
    const trimmed = patch.libraryDir.trim();
    if (trimmed === "") throw new Error("libraryDir cannot be empty.");
    const previous = readSetting(db, "library_dir") ?? "";
    writeSetting(db, "library_dir", trimmed);
    if (previous.trim() !== "" && stripForCompare(previous) !== stripForCompare(trimmed)) {
      repointLibraryRoot(db, previous, trimmed);
    }
  }
  if (patch.discogs !== undefined) {
    if (patch.discogs === null) {
      writeSetting(db, "discogs_username", "");
      writeSetting(db, "discogs_token", "");
    } else {
      writeSetting(db, "discogs_username", patch.discogs.username.trim());
      writeSetting(db, "discogs_token", patch.discogs.token.trim());
    }
  }
};
