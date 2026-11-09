import { describe, expect, it } from "vitest";

import { RELEASE_STATUS } from "../src/db/schema.ts";
import { FAILURE_KIND } from "../src/releases/failure-kind.ts";
import { computeNextAction } from "../src/releases/next-action.ts";

describe("computeNextAction", () => {
  it("offers compare when candidates contest", () => {
    const next = computeNextAction({
      status: RELEASE_STATUS.candidates_found,
      statusMessage: null,
      hasCandidates: true,
      allCandidatesBelowFloor: false,
      hasContestedCandidates: true,
      failureKind: null,
      libraryPath: null,
      filesDone: null,
      filesTotal: null,
    });
    expect(next.kind).toBe("compare");
    expect(next.label).toBe("Compare");
  });

  it("omits a button for an in-progress hunt with nothing to do", () => {
    const next = computeNextAction({
      status: RELEASE_STATUS.downloaded,
      statusMessage: null,
      hasCandidates: false,
      allCandidatesBelowFloor: false,
      hasContestedCandidates: false,
      failureKind: null,
      libraryPath: "/music/foo",
      filesDone: 8,
      filesTotal: 8,
    });
    expect(next.kind).toBe("open_folder");
    expect(next.label).toBe("Open folder");
  });
});
