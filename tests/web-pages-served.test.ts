import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import type { AppConfig } from "../src/config.ts";
import { createSchema } from "../src/db/schema.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

const config: AppConfig = {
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
};

describe("page routes", () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof buildApp>;
  let webDistDir: string;

  beforeEach(async () => {
    webDistDir = mkdtempSync(join(tmpdir(), "web-dist-"));
    writeFileSync(join(webDistDir, "index.html"), "<!doctype html><title>Collection</title>");
    db = new DatabaseSync(":memory:");
    createSchema(db);
    app = buildApp(db, { config, webDistDir, telemetry: createMemoryTelemetry() });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    db.close();
    rmSync(webDistDir, { recursive: true, force: true });
  });

  // Every page has its own URL, so a refresh or a shared link is served the app rather than a 404.
  it.each([
    "/",
    "/hunt",
    "/needs-you",
    "/search",
    "/settings",
    "/waiting",
    "/downloads",
    "/failed",
    "/manual",
    "/monitor",
  ])("serves the app at %s", async (url) => {
    const response = await app.inject({ method: "GET", url });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("<!doctype html>");
  });

  it("still answers unknown API paths with a JSON 404", async () => {
    const response = await app.inject({ method: "GET", url: "/api/nope" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "Not found" });
  });
});
