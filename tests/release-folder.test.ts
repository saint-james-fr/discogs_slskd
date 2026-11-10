import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { audioFilesIn } from "../src/library/release-folder.ts";

describe("release folder", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "release-folder-"));
  });

  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("returns null when the path cannot be listed", () => {
    const notADir = join(tmp, "file");
    writeFileSync(notADir, "x");
    expect(audioFilesIn(notADir)).toBeNull();
  });
});
