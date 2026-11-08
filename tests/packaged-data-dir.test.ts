import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { loadConfig, type AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { dataDir, envFilePath, resourcesDir } from "../src/paths.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

// A packaged build runs with DARKSOULSEEK_DATA set to a directory outside the .app, and everything the app
// writes has to land there instead of next to the binary. That is what makes replacing the app safe.

const baseConfig = (overrides: Partial<AppConfig> = {}): AppConfig => ({
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 30_000,
  slskd: null,
  downloadsDir: "",
  incompleteDir: "",
  libraryDir: "",
  discogs: null,
  ...overrides,
});

describe("packaged data directory", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "darksoulseek-data-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("defaults to the working directory when DARKSOULSEEK_DATA is unset", () => {
    expect(dataDir({})).toBe(process.cwd());
  });

  it("puts the database, .env and resources under DARKSOULSEEK_DATA", () => {
    const env = { DARKSOULSEEK_DATA: dir };
    expect(dataDir(env)).toBe(dir);
    expect(envFilePath(env)).toBe(join(dir, ".env"));
    expect(loadConfig(env).dbPath).toBe(join(dir, "app.db"));
  });

  it("resolves a relative DB_PATH against the data directory, not the working directory", () => {
    expect(loadConfig({ DARKSOULSEEK_DATA: dir, DB_PATH: "./data/app.db" }).dbPath).toBe(join(dir, "data/app.db"));
  });

  it("keeps an absolute DB_PATH as written, which is what a migrated install has", () => {
    const absolute = join(dir, "elsewhere.db");
    expect(loadConfig({ DARKSOULSEEK_DATA: dir, DB_PATH: absolute }).dbPath).toBe(absolute);
  });

  it("reads compose resources from DARKSOULSEEK_RESOURCES", () => {
    expect(resourcesDir({ DARKSOULSEEK_RESOURCES: dir })).toBe(dir);
    expect(resourcesDir({})).toBe(process.cwd());
  });
});

describe("health endpoint", () => {
  it("answers even when nothing is configured, which is what the launcher polls", async () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const app = buildApp(db, { config: baseConfig(), telemetry: createMemoryTelemetry(), redisStatus: () => "up" });

    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, redis: "up", slskdConfigured: false, needsSetup: true });
    db.close();
  });
});

describe("setup writes .env outside the bundle", () => {
  it("writes the .env into the data directory and points slskd state there too", async () => {
    const data = mkdtempSync(join(tmpdir(), "darksoulseek-setup-"));
    const resources = mkdtempSync(join(tmpdir(), "darksoulseek-res-"));
    try {
      const db = new DatabaseSync(":memory:");
      createSchema(db);
      const media = join(data, "media");
      const app = buildApp(db, {
        config: baseConfig(),
        telemetry: createMemoryTelemetry(),
        repoRoot: resources,
        dataDir: data,
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/onboarding",
        payload: {
          downloadsDir: join(media, "downloads"),
          incompleteDir: join(media, "incomplete"),
          libraryDir: join(media, "library"),
          soulseekUsername: "someone",
          soulseekPassword: "a-password",
          startContainers: false,
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: true });

      const written = readFileSync(join(data, ".env"), "utf8");
      expect(written).toContain(`SLSKD_DOWNLOADS_HOST_DIR=${join(media, "downloads")}`);
      expect(written).toContain(`SLSKD_STATE_HOST_DIR=${join(data, "data", "slskd")}`);
      expect(written).toContain("COMPOSE_PROJECT_NAME=darksoulseek");
      db.close();
    } finally {
      rmSync(data, { recursive: true, force: true });
      rmSync(resources, { recursive: true, force: true });
    }
  });
});
