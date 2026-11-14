import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readBuildInfo } from "../build-info.ts";
import { INSTALL_MIGRATIONS, migrationAppliesHere, type MigrationContext, type MigrationPhase } from "./registry.ts";
import { markMigrationApplied, readMigrationState } from "./migration-state.ts";
import { shouldRunMigration } from "./semver.ts";

export type RunInstallMigrationsOptions = MigrationContext & {
  phase: MigrationPhase;
  platform?: NodeJS.Platform;
  previousVersion?: string | null;
  log?: (message: string) => void;
};

const readPreviousVersion = (dataDir: string, explicit: string | null | undefined): string => {
  if (explicit !== undefined && explicit !== null && explicit.trim() !== "") return explicit.trim();
  const ledger = readMigrationState(dataDir);
  if (ledger.lastAppVersion !== "0.0.0") return ledger.lastAppVersion;
  const installMeta = join(dataDir, ".install-meta.json");
  if (existsSync(installMeta)) {
    try {
      const parsed = JSON.parse(readFileSync(installMeta, "utf8")) as { appVersion?: unknown };
      if (typeof parsed.appVersion === "string" && parsed.appVersion.trim() !== "") {
        return parsed.appVersion.trim();
      }
    } catch {
      /* ignore */
    }
  }
  return "0.0.0";
};

export type RunInstallMigrationsResult =
  | { ok: true; ran: string[] }
  | { ok: false; message: string; blocking: boolean };

export const runInstallMigrations = async (options: RunInstallMigrationsOptions): Promise<RunInstallMigrationsResult> => {
  const platform = options.platform ?? process.platform;
  const currentVersion = options.currentVersion.trim() !== "" ? options.currentVersion : readBuildInfo().version;
  const previousVersion = readPreviousVersion(options.dataDir, options.previousVersion);
  const state = readMigrationState(options.dataDir);
  const log = options.log ?? (() => {});

  const ran: string[] = [];

  for (const migration of INSTALL_MIGRATIONS) {
    if (migration.phase !== options.phase) continue;
    if (state.appliedIds.includes(migration.id)) continue;

    const crossesBoundary = shouldRunMigration(previousVersion, currentVersion, migration.introducedIn);
    const freshAtIntroduced =
      previousVersion === "0.0.0" && currentVersion === migration.introducedIn && state.appliedIds.length === 0;
    if (!crossesBoundary && !freshAtIntroduced) continue;

    if (!migrationAppliesHere(migration, platform)) {
      markMigrationApplied(options.dataDir, migration.id, currentVersion);
      continue;
    }

    const result = await migration.run(options);
    if (!result.ok) {
      return { ok: false, message: result.message, blocking: result.blocking };
    }
    markMigrationApplied(options.dataDir, migration.id, currentVersion);
    ran.push(migration.id);
    log(`Migration ${migration.id} finished.`);
  }

  return { ok: true, ran };
};