import { describe, expect, it } from "vitest";

import { libraryMoveUserHint } from "../src/releases/failure-reason.ts";

describe("libraryMoveUserHint", () => {
  it("names missing staging files, not a bad library path", () => {
    const hint = libraryMoveUserHint(3, [
      "Could not move files to the library: Downloaded file not found on disk: 01.flac",
    ]);
    expect(hint.lead).toBe("3 releases could not be moved into the library");
    expect(hint.detail).toContain("missing on disk");
    expect(hint.detail).not.toContain("library folder could not be written");
  });

  it("names a folder write failure", () => {
    const hint = libraryMoveUserHint(1, ["Could not move files to the library: EACCES: permission denied"]);
    expect(hint.detail).toContain("library folder could not be written");
  });
});
