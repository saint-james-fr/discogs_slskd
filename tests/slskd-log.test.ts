import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readSlskdLogExcerpt } from "../src/doctor/host.ts";

describe("readSlskdLogExcerpt", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "slskd-log-"));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("redacts secrets and tails lines", () => {
    const lines = Array.from({ length: 50 }, (_, index) => `line ${index}`);
    lines.push("password=supersecret");
    writeFileSync(join(dataDir, "slskd.log"), `${lines.join("\n")}\n`, "utf8");
    const excerpt = readSlskdLogExcerpt(dataDir, 10);
    expect(excerpt).toMatch(/password=\*\*\*/);
    expect(excerpt?.split("\n").length).toBeLessThanOrEqual(10);
  });
});