import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { readMigrationState, MIGRATION_STATE_FILE } from "../src/migrations/migration-state.ts";
import { runInstallMigrations } from "../src/migrations/runner.ts";
import { compareSemver, shouldRunMigration } from "../src/migrations/semver.ts";
import {
  appVersion,
  dropSearchConcurrencyMigrationIntroducedIn,
  waveOneInstallMigrationsIntroducedIn,
} from "../src/migrations/versions.ts";
import { writeSetting } from "../src/settings/store.ts";

describe("semver", () => {
  it("compares x.y.z", () => {
    const introduced = waveOneInstallMigrationsIntroducedIn();
    const prior = "0.0.1";
    expect(compareSemver(prior, introduced)).toBeLessThan(0);
    expect(shouldRunMigration(prior, introduced, introduced)).toBe(true);
    expect(shouldRunMigration(introduced, appVersion(), introduced)).toBe(false);
  });
});

describe("runInstallMigrations", () => {
  let dataDir: string;
  let db: DatabaseSync;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "migrations-"));
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("records redis migration on upgrade across the ship version", async () => {
    const introduced = waveOneInstallMigrationsIntroducedIn();
    const [major = 0, minor = 0, patch = 0] = introduced.split(".").map(Number);
    const previous = patch > 0 ? `${major}.${minor}.${patch - 1}` : `${major}.${Math.max(0, minor - 1)}.${patch}`;
    writeFileSync(join(dataDir, ".install-meta.json"), JSON.stringify({ appVersion: previous }), "utf8");
    const result = await runInstallMigrations({
      phase: "server",
      dataDir,
      currentVersion: introduced,
      db,
      redisDeps: {},
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.ran).toContain("redis-to-sqlite");
    const state = readMigrationState(dataDir);
    expect(state.appliedIds).toContain("redis-to-sqlite");
  });

  it("drops a stored search_concurrency on upgrade across 1.0.65", async () => {
    const introduced = dropSearchConcurrencyMigrationIntroducedIn;
    const [major = 1, minor = 0, patch = 65] = introduced.split(".").map(Number);
    const previous = patch > 0 ? `${major}.${minor}.${patch - 1}` : `${major}.${Math.max(0, minor - 1)}.${patch}`;
    writeSetting(db, "search_concurrency", "10");
    const result = await runInstallMigrations({
      phase: "server",
      dataDir,
      currentVersion: introduced,
      previousVersion: previous,
      db,
      redisDeps: {},
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.ran).toContain("drop-search-concurrency-setting");
    const state = readMigrationState(dataDir);
    expect(state.appliedIds).toContain("drop-search-concurrency-setting");
    expect(db.prepare("SELECT value FROM settings WHERE key = 'search_concurrency'").get()).toBeUndefined();
  });

  it("does not re-run an applied migration", async () => {
    const introduced = waveOneInstallMigrationsIntroducedIn();
    const [major = 0, minor = 0, patch = 0] = introduced.split(".").map(Number);
    const next = `${major}.${minor}.${patch + 1}`;
    writeFileSync(
      join(dataDir, MIGRATION_STATE_FILE),
      JSON.stringify({
        lastAppVersion: introduced,
        appliedIds: ["redis-to-sqlite", "drop-search-concurrency-setting"],
      }),
      "utf8",
    );
    const result = await runInstallMigrations({
      phase: "server",
      dataDir,
      currentVersion: next,
      previousVersion: introduced,
      db,
      redisDeps: {},
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.ran).toEqual([]);
  });
});