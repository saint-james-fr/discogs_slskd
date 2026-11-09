import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ensureDockerOnPath } from "../electron/docker.ts";

// electron/ imports `electron`, which tests cannot load. This file only exercises the pure PATH repair, so the
// import below is the one place that would fail if docker.ts grew a runtime Electron dependency.
describe("ensureDockerOnPath", () => {
  it("appends a directory that holds a docker binary, so a Finder-launched app can find it", () => {
    const dir = mkdtempSync(join(tmpdir(), "darksoulseek-path-"));
    writeFileSync(join(dir, "docker"), "#!/bin/sh\n");
    const before = process.env.PATH;
    try {
      // launchd's PATH is what a double-clicked app starts with: no Homebrew, no /usr/local/bin.
      process.env.PATH = "/usr/bin:/bin";
      const added = ensureDockerOnPath([dir]);
      expect(added).toEqual([dir]);
      expect(process.env.PATH).toBe(`/usr/bin:/bin:${dir}`);
    } finally {
      process.env.PATH = before;
    }
  });

  it("adds nothing twice, and ignores a directory with no docker in it", () => {
    const dir = mkdtempSync(join(tmpdir(), "darksoulseek-path-"));
    const empty = mkdtempSync(join(tmpdir(), "darksoulseek-empty-"));
    mkdirSync(join(empty, "not-docker"), { recursive: true });
    writeFileSync(join(dir, "docker"), "#!/bin/sh\n");
    const before = process.env.PATH;
    try {
      process.env.PATH = `/usr/bin:${dir}`;
      expect(ensureDockerOnPath([dir, empty])).toEqual([]);
      expect(process.env.PATH).toBe(`/usr/bin:${dir}`);
    } finally {
      process.env.PATH = before;
    }
  });
});
