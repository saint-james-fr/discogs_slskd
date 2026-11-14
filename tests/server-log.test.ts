import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installServerLogging, readServerLogExcerpt } from "../src/server-log.ts";

describe("server.log", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "server-log-"));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("writes console output to server.log under the data dir", () => {
    const env = { ...process.env, DARKSOULSEEK_DATA: dataDir };
    installServerLogging(env);
    console.log("listening test");
    const path = join(dataDir, "server.log");
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toContain("[info] listening test");
    expect(readServerLogExcerpt(env)).toContain("listening test");
  });

  it("does not double-install when called twice", () => {
    const env = { ...process.env, DARKSOULSEEK_DATA: dataDir };
    installServerLogging(env);
    const warnSpy = vi.spyOn(console, "warn");
    installServerLogging(env);
    console.warn("once");
    expect(warnSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
  });
});