import { describe, expect, it } from "vitest";

import { FAILURE_REASON, searchFailurePresentation, searchStoppedUserHint } from "../src/releases/failure-reason.ts";
import { computeNextAction } from "../src/releases/next-action.ts";
import { RELEASE_STATUS } from "../src/db/schema.ts";
import { FAILURE_KIND } from "../src/releases/failure-kind.ts";

describe("searchFailurePresentation", () => {
  it("surfaces reachability in the headline", () => {
    const { headline } = searchFailurePresentation("Could not reach Soulseek", FAILURE_REASON.fetch_failed);
    expect(headline).toBe("Could not reach Soulseek");
  });

  it("uses the stored message when the reason is generic", () => {
    const { headline } = searchFailurePresentation(
      "Interrupted by a restart. Search again.",
      FAILURE_REASON.search_stopped,
    );
    expect(headline).toBe("Search stopped early");
  });

  it("maps a user-facing message into the failed row", () => {
    const next = computeNextAction({
      status: RELEASE_STATUS.failed,
      statusMessage: "Soulseek took too long to answer",
      hasCandidates: false,
      allCandidatesBelowFloor: false,
      candidateNote: null,
      hasContestedCandidates: false,
      hasIncompleteAlbum: false,
      failureKind: FAILURE_KIND.search,
      failureReason: FAILURE_REASON.slskd_unreachable,
      libraryPath: null,
      filesDone: null,
      filesTotal: null,
    });
    expect(next.headline).toBe("Could not reach Soulseek");
    expect(next.detail).toContain("too long");
  });
});

describe("searchStoppedUserHint", () => {
  it("mentions restart when messages do", () => {
    const hint = searchStoppedUserHint(2, ["Interrupted by a restart. Search again."]);
    expect(hint.detail).toContain("interrupted");
  });
});
