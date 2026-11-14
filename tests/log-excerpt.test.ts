import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readRotatedLogTail } from "../src/log-excerpt.ts";

describe("readRotatedLogTail", () => {
  let dir: string;
  let logPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rot-log-"));
    logPath = join(dir, "app.log");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("joins the backup file before the active log", () => {
    writeFileSync(`${logPath}.1`, "from-backup\n", "utf8");
    writeFileSync(logPath, "from-active\n", "utf8");
    expect(readRotatedLogTail(logPath, { lines: 10 })).toBe("from-backup\nfrom-active");
  });

  it("caps by line count from the newest end", () => {
    writeFileSync(logPath, Array.from({ length: 20 }, (_, i) => `line-${i}`).join("\n"), "utf8");
    expect(readRotatedLogTail(logPath, { lines: 3 })).toBe("line-17\nline-18\nline-19");
  });

  it("returns the newest line from a very large file without loading it whole", () => {
    writeFileSync(logPath, `${"stale\n".repeat(50_000)}fresh-tail\n`, "utf8");
    expect(readRotatedLogTail(logPath, { lines: 1, maxBytes: 64 })).toBe("fresh-tail");
  });
});