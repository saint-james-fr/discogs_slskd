import { describe, expect, it } from "vitest";

import { RELEASE_STATUS } from "../src/db/schema.ts";
import { FAILURE_KIND } from "../src/releases/failure-kind.ts";
import { FAILURE_REASON } from "../src/releases/failure-reason.ts";
import { computeNextAction } from "../src/releases/next-action.ts";

describe("computeNextAction", () => {
  it("offers compare when candidates contest", () => {
    const next = computeNextAction({
      status: RELEASE_STATUS.candidates_found,
      statusMessage: null,
      hasCandidates: true,
      allCandidatesBelowFloor: false,
      candidateNote: null,
      hasContestedCandidates: true,
      hasIncompleteAlbum: false,
      failureKind: null,
      failureReason: null,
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
      candidateNote: null,
      hasContestedCandidates: false,
      hasIncompleteAlbum: false,
      failureKind: null,
      failureReason: null,
      libraryPath: "/music/foo",
      filesDone: 8,
      filesTotal: 8,
    });
    expect(next.kind).toBe("open_folder");
    expect(next.label).toBe("Open folder");
  });

  it("offers compare when a contested download stops", () => {
    const next = computeNextAction({
      status: RELEASE_STATUS.failed,
      statusMessage: "1 of 3 tracks did not arrive",
      hasCandidates: true,
      allCandidatesBelowFloor: false,
      candidateNote: "Complete MP3 or short FLAC.",
      hasContestedCandidates: true,
      hasIncompleteAlbum: false,
      failureKind: FAILURE_KIND.download,
      failureReason: null,
      libraryPath: null,
      filesDone: null,
      filesTotal: null,
    });
    expect(next.kind).toBe("compare");
    expect(next.label).toBe("Compare");
  });

  it("opens review for a library move failure", () => {
    const next = computeNextAction({
      status: RELEASE_STATUS.failed,
      statusMessage: "Could not move files to the library: file missing",
      hasCandidates: true,
      allCandidatesBelowFloor: false,
      candidateNote: null,
      hasContestedCandidates: false,
      hasIncompleteAlbum: false,
      failureKind: FAILURE_KIND.download,
      failureReason: FAILURE_REASON.library_move,
      libraryPath: "/music/foo",
      filesDone: 12,
      filesTotal: 12,
    });
    expect(next.kind).toBe("review");
    expect(next.label).toBe("See why");
    expect(next.headline).toBe("Could not file");
  });

  it("offers compare for a partial mix still short of the tracklist", () => {
    const next = computeNextAction({
      status: RELEASE_STATUS.downloaded,
      statusMessage: null,
      hasCandidates: true,
      allCandidatesBelowFloor: false,
      hasContestedCandidates: false,
      hasIncompleteAlbum: true,
      candidateNote: null,
      failureKind: null,
      failureReason: null,
      libraryPath: "/music/ep",
      filesDone: 5,
      filesTotal: 7,
    });
    expect(next.kind).toBe("compare");
    expect(next.headline).toBe("Still missing tracks");
  });
});
