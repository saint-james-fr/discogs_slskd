import type { DatabaseSync } from "node:sqlite";

import { migrateRedisState, type MigrationDeps as RedisMigrationDeps } from "../db/redis-migration.ts";
import {
  migrateSlskdRuntime,
  type MigrationDeps as SlskdRuntimeDeps,
  type MigrationOutcome as SlskdMigrationOutcome,
} from "../slskd/docker-migration.ts";
import { dropLegacySearchConcurrencySetting } from "../settings/runtime-settings.ts";
import { dropSearchConcurrencyMigrationIntroducedIn, waveOneInstallMigrationsIntroducedIn } from "./versions.ts";

export type MigrationPhase = "electron" | "server";

export type MigrationContext = {
  dataDir: string;
  currentVersion: string;
  db?: DatabaseSync;
  redisDeps?: Omit<RedisMigrationDeps, "dataDir">;
  slskdRuntimeDeps?: Omit<SlskdRuntimeDeps, "dataDir">;
};

export type MigrationRunResult =
  | { ok: true }
  | { ok: false; blocking: boolean; message: string };

export type InstallMigration = {
  id: string;
  introducedIn: string;
  platforms: readonly NodeJS.Platform[] | "all";
  phase: MigrationPhase;
  blocking: boolean;
  run: (ctx: MigrationContext) => Promise<MigrationRunResult>;
};

const platformOk = (migration: InstallMigration, platform: NodeJS.Platform): boolean =>
  migration.platforms === "all" || migration.platforms.includes(platform);

const waveOne = waveOneInstallMigrationsIntroducedIn();

const redisToSqlite: InstallMigration = {
  id: "redis-to-sqlite",
  introducedIn: waveOne,
  platforms: "all",
  phase: "server",
  blocking: false,
  run: async (ctx) => {
    if (ctx.db === undefined) return { ok: false, blocking: true, message: "Database required for redis-to-sqlite." };
    const outcome = await migrateRedisState(ctx.db, { dataDir: ctx.dataDir, ...ctx.redisDeps });
    if (outcome.kind === "failed") return { ok: false, blocking: false, message: outcome.message };
    return { ok: true };
  },
};

const dropSearchConcurrency: InstallMigration = {
  id: "drop-search-concurrency-setting",
  introducedIn: dropSearchConcurrencyMigrationIntroducedIn,
  platforms: "all",
  phase: "server",
  blocking: false,
  run: async (ctx) => {
    if (ctx.db === undefined) {
      return { ok: false, blocking: true, message: "Database required for drop-search-concurrency-setting." };
    }
    dropLegacySearchConcurrencySetting(ctx.db);
    return { ok: true };
  },
};

const dockerSlskdOff: InstallMigration = {
  id: "docker-slskd-off",
  introducedIn: waveOne,
  platforms: ["darwin"],
  phase: "electron",
  blocking: true,
  run: async (ctx) => {
    if (ctx.slskdRuntimeDeps === undefined) {
      return { ok: false, blocking: true, message: "docker-slskd-off deps missing." };
    }
    const deps: SlskdRuntimeDeps = { dataDir: ctx.dataDir, ...ctx.slskdRuntimeDeps };
    const outcome: SlskdMigrationOutcome = await migrateSlskdRuntime(deps);
    if (outcome.kind === "failed") return { ok: false, blocking: true, message: outcome.message };
    return { ok: true };
  },
};

export const INSTALL_MIGRATIONS: readonly InstallMigration[] = [redisToSqlite, dropSearchConcurrency, dockerSlskdOff].sort(
  (a, b) =>
  a.introducedIn.localeCompare(b.introducedIn) === 0 ? a.id.localeCompare(b.id) : a.introducedIn.localeCompare(b.introducedIn),
);

export const migrationAppliesHere = (migration: InstallMigration, platform: NodeJS.Platform): boolean =>
  platformOk(migration, platform);