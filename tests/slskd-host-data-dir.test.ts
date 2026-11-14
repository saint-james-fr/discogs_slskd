import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { slskdHostDataDir } from "../src/paths.ts";

describe("slskdHostDataDir", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(homedir(), "dss-host-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("uses install dir when slskd.log lives next to the database", () => {
    writeFileSync(join(dir, "slskd.log"), "ok\n", "utf8");
    expect(slskdHostDataDir({ ...process.env, DARKSOULSEEK_DATA: dir })).toBe(dir);
  });

  it("defaults dev servers toward Application Support when no marker is beside the repo db", () => {
    expect(slskdHostDataDir({ ...process.env, DARKSOULSEEK_DATA: "" })).toContain("darksoulseek");
  });
});