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

  it("offers view missing for a partial mix still short of the tracklist", () => {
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
    expect(next.kind).toBe("review");
    expect(next.headline).toBe("Incomplete tracklist");
    expect(next.detail).toBe("");
    expect(next.label).toBe("View missing");
  });

  it("counts the track gap on an incomplete album row", () => {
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
      filesDone: null,
      filesTotal: null,
      coveredTracks: 1,
      albumTracks: 3,
    });
    expect(next.headline).toBe("Incomplete tracklist");
    expect(next.detail).toBe("1 of 3 tracks");
  });

  describe("a downloaded album's count", () => {
    const downloaded = (extra: {
      coveredTracks?: number | null;
      albumTracks?: number | null;
      canFillGap?: boolean;
    }) =>
      computeNextAction({
        status: RELEASE_STATUS.downloaded,
        statusMessage: null,
        hasCandidates: false,
        allCandidatesBelowFloor: false,
        hasContestedCandidates: false,
        hasIncompleteAlbum: false,
        candidateNote: null,
        failureKind: null,
        failureReason: null,
        libraryPath: "/music/ep",
        filesDone: null,
        filesTotal: null,
        ...extra,
      });

    it("names the gap against the album's own length", () => {
      const next = downloaded({ coveredTracks: 1, albumTracks: 3 });
      expect(next.headline).toBe("In library");
      expect(next.detail).toBe("1 of 3 tracks");
      expect(next.tone).toBe("warn");
    });

    it("keeps a complete album plain and green", () => {
      const next = downloaded({ coveredTracks: 3, albumTracks: 3 });
      expect(next.detail).toBe("3 tracks");
      expect(next.tone).toBe("ok");
    });

    it("warns on a count with no denominator rather than claiming completeness", () => {
      const next = downloaded({ coveredTracks: 2, albumTracks: null });
      expect(next.detail).toBe("2 tracks");
      expect(next.tone).toBe("warn");
    });

    it("keeps Open folder when the album is short", () => {
      const next = downloaded({ coveredTracks: 1, albumTracks: 3 });
      expect(next.kind).toBe("open_folder");
      expect(next.detail).toBe("1 of 3 tracks");
      expect(next.label).toBe("Open folder");
      expect(next.tone).toBe("warn");
    });

    it("never nags on a complete album", () => {
      const next = downloaded({ coveredTracks: 3, albumTracks: 3 });
      expect(next.kind).toBe("open_folder");
      expect(next.detail).toBe("3 tracks");
      expect(next.tone).toBe("ok");
    });

    it("falls back to the download rows when coverage is unknown", () => {
      const next = computeNextAction({
        status: RELEASE_STATUS.downloaded,
        statusMessage: null,
        hasCandidates: false,
        allCandidatesBelowFloor: false,
        hasContestedCandidates: false,
        hasIncompleteAlbum: false,
        candidateNote: null,
        failureKind: null,
        failureReason: null,
        libraryPath: "/music/ep",
        filesDone: 3,
        filesTotal: 3,
      });
      expect(next.detail).toBe("3 tracks");
      expect(next.tone).toBe("ok");
    });
  });
});
