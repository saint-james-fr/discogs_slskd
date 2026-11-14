import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { REDIS_MARKER, RUNTIME_SQLITE } from "../db/redis-migration.ts";
import { RUNTIME_NATIVE, RUNTIME_MARKER } from "../slskd/docker-migration.ts";

export const MIGRATION_STATE_FILE = "migration-state.json";

export type MigrationState = {
  lastAppVersion: string;
  appliedIds: string[];
};

const emptyState = (): MigrationState => ({ lastAppVersion: "0.0.0", appliedIds: [] });

export const readMigrationState = (dataDir: string): MigrationState => {
  const path = join(dataDir, MIGRATION_STATE_FILE);
  if (!existsSync(path)) return bootstrapFromLegacyMarkers(dataDir);
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<MigrationState>;
    const appliedIds = Array.isArray(parsed.appliedIds)
      ? parsed.appliedIds.filter((entry): entry is string => typeof entry === "string")
      : [];
    const lastAppVersion = typeof parsed.lastAppVersion === "string" ? parsed.lastAppVersion : "0.0.0";
    return { lastAppVersion, appliedIds };
  } catch {
    return bootstrapFromLegacyMarkers(dataDir);
  }
};

const bootstrapFromLegacyMarkers = (dataDir: string): MigrationState => {
  const appliedIds: string[] = [];
  const redisMarker = join(dataDir, REDIS_MARKER);
  if (existsSync(redisMarker) && readFileSync(redisMarker, "utf8").trim() === RUNTIME_SQLITE) {
    appliedIds.push("redis-to-sqlite");
  }
  const slskdMarker = join(dataDir, RUNTIME_MARKER);
  if (existsSync(slskdMarker) && readFileSync(slskdMarker, "utf8").trim() === RUNTIME_NATIVE) {
    appliedIds.push("docker-slskd-off");
  }
  if (appliedIds.length === 0) return emptyState();
  return { lastAppVersion: "0.0.0", appliedIds };
};

export const writeMigrationState = (dataDir: string, state: MigrationState): void => {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MIGRATION_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`, "utf8");
};

export const markMigrationApplied = (dataDir: string, id: string, currentVersion: string): MigrationState => {
  const state = readMigrationState(dataDir);
  if (!state.appliedIds.includes(id)) state.appliedIds.push(id);
  state.lastAppVersion = currentVersion;
  writeMigrationState(dataDir, state);
  return state;
};