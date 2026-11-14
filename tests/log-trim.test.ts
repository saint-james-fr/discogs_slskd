import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_LOG_MAX_BYTES, trimLogFileIfNeeded } from "../src/log-trim.ts";

describe("trimLogFileIfNeeded", () => {
  let dir: string;
  let logPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "log-trim-"));
    logPath = join(dir, "slskd.log");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("does nothing when the file is under the size cap", () => {
    writeFileSync(logPath, "small\n", "utf8");
    trimLogFileIfNeeded(logPath, { maxBytes: 100 });
    expect(existsSync(logPath)).toBe(true);
    expect(statSync(logPath).size).toBe(6);
  });

  it("copies an oversized file to .1 and truncates the active file in place", () => {
    writeFileSync(logPath, "x".repeat(200), "utf8");
    trimLogFileIfNeeded(logPath, { maxBytes: 100, backups: 1 });
    expect(existsSync(logPath)).toBe(true);
    expect(statSync(logPath).size).toBe(0);
    expect(readFileSync(`${logPath}.1`, "utf8").length).toBe(200);
  });

  it("drops the previous .1 when rolling again", () => {
    writeFileSync(logPath, "b".repeat(DEFAULT_LOG_MAX_BYTES + 1), "utf8");
    writeFileSync(`${logPath}.1`, "old-backup", "utf8");
    trimLogFileIfNeeded(logPath, { maxBytes: 100, backups: 1 });
    expect(existsSync(`${logPath}.1`)).toBe(true);
    expect(readFileSync(`${logPath}.1`, "utf8").length).toBe(DEFAULT_LOG_MAX_BYTES + 1);
  });

  it("truncates an oversized .1 left behind by a legacy rename", () => {
    writeFileSync(`${logPath}.1`, "y".repeat(200), "utf8");
    trimLogFileIfNeeded(logPath, { maxBytes: 100, backups: 1 });
    expect(statSync(`${logPath}.1`).size).toBe(0);
  });
});