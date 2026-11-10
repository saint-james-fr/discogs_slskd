import type { ReleaseStatus } from "../db/schema.ts";
import { FAILURE_KIND, type FailureKind } from "./failure-kind.ts";
import {
  FAILURE_REASON,
  failureDetail,
  searchFailurePresentation,
  type FailureReason,
} from "./failure-reason.ts";

export type NextActionKind =
  | "none"
  | "take_copy"
  | "compare"
  | "take_anyway"
  | "hunt_again"
  | "call_off"
  | "try_peer"
  | "fix_terms"
  | "complete"
  | "open_folder"
  | "fill_gap"
  | "hunt"
  | "cancel"
  | "review";

export type NextAction = {
  kind: NextActionKind;
  /** Primary line in the state column — said once, no pill repeat. */
  headline: string;
  /** Evidence line under the headline (format, progress, reason). */
  detail: string;
  /** Button label in the action column. Empty means no button. */
  label: string;
  /** State dot colour token for CSS. */
  tone: "ok" | "warn" | "bad" | "info" | "neutral";
};

type NextActionInput = {
  status: ReleaseStatus;
  statusMessage: string | null;
  hasCandidates: boolean;
  allCandidatesBelowFloor: boolean;
  hasContestedCandidates: boolean;
  hasIncompleteAlbum: boolean;
  /** Why this release in particular is flagged, so the row does not just repeat its lane's title. */
  candidateNote: string | null;
  failureKind: FailureKind | null;
  failureReason: FailureReason | null;
  libraryPath: string | null;
  filesDone: number | null;
  filesTotal: number | null;
  /** Tracks the album has and how many of them are on disk. Null when the album's length is unknown. */
  coveredTracks?: number | null;
  albumTracks?: number | null;
  /** A candidate still holds files the library lacks, so the gap can be filled without hunting again. */
  canFillGap?: boolean;
};

const pluralOf = (count: number, noun: string): string => `${count} ${count === 1 ? noun : `${noun}s`}`;

const inLibraryDetail = (filesDone: number | null, filesTotal: number | null): string => {
  if (filesTotal === null || filesDone === null || filesTotal <= 0) return "";
  return filesDone === filesTotal ? pluralOf(filesTotal, "track") : `${filesDone} of ${filesTotal} tracks`;
};

const headlineForStatus = (status: ReleaseStatus, statusMessage: string | null): string => {
  switch (status) {
    case "candidates_found":
      return "A source is ready";
    case "searching":
      return "Hunting";
    case "search_queued":
      return "Queued for search";
    case "queued":
      return "Waiting to start";
    case "downloading":
      return "Downloading";
    case "downloaded":
      return "In library";
    case "no_good_match":
      return "No source found";
    case "failed":
      return statusMessage !== null && statusMessage.trim() !== "" ? `Stopped: ${statusMessage}` : "Stopped";
    case "not_searched":
      return "Never hunted";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
};

export const computeNextAction = (input: NextActionInput): NextAction => {
  const {
    status,
    statusMessage,
    hasCandidates,
    allCandidatesBelowFloor,
    hasContestedCandidates,
    hasIncompleteAlbum,
    candidateNote,
    failureKind,
    failureReason,
    libraryPath,
    filesDone,
    filesTotal,
    coveredTracks = null,
    albumTracks = null,
    canFillGap = false,
  } = input;

  if (status === "candidates_found") {
    if (hasContestedCandidates) {
      return {
        kind: "compare",
        headline: "Sources disagree",
        detail: candidateNote ?? "The best quality and the most complete are not the same one.",
        label: "Compare",
        tone: "warn",
      };
    }
    if (allCandidatesBelowFloor) {
      return {
        kind: "take_anyway",
        headline: "Under your floor",
        detail: candidateNote ?? "Every source is below the quality you asked for.",
        label: "Take anyway",
        tone: "warn",
      };
    }
    return {
      kind: "take_copy",
      headline: "A source is ready",
      detail: "",
      label: "Download it",
      tone: "ok",
    };
  }

  if (status === "no_good_match") {
    return {
      kind: "hunt_again",
      headline: "No source found",
      detail: statusMessage ?? "",
      label: "Hunt again",
      tone: "neutral",
    };
  }

  if (status === "failed") {
    if (failureReason === FAILURE_REASON.library_move) {
      return {
        kind: "review",
        headline: "Could not file",
        detail: "It downloaded, but could not be moved into your library.",
        label: "See why",
        tone: "bad",
      };
    }
    const isSearch = failureKind === FAILURE_KIND.search;
    if (isSearch) {
      const presentation = searchFailurePresentation(statusMessage, failureReason);
      return {
        kind: "fix_terms",
        headline: presentation.headline,
        detail: presentation.detail,
        label: "Edit the search",
        tone: "bad",
      };
    }
    const detail = failureDetail(statusMessage, failureReason);
    const stoppedDetail = detail === "" ? "Another source may work." : detail;
    if (hasCandidates && hasContestedCandidates) {
      return {
        kind: "compare",
        headline: "Download stopped",
        detail: candidateNote ?? `${stoppedDetail} Pick a different mix or folder.`,
        label: "Compare",
        tone: "bad",
      };
    }
    if (hasCandidates && allCandidatesBelowFloor) {
      return {
        kind: "take_anyway",
        headline: "Download stopped",
        detail: candidateNote ?? stoppedDetail,
        label: "Take anyway",
        tone: "bad",
      };
    }
    return {
      kind: "try_peer",
      headline: "Download stopped",
      detail: stoppedDetail,
      label: "Try another source",
      tone: "bad",
    };
  }

  if (status === "not_searched") {
    return {
      kind: "hunt",
      headline: "Never hunted",
      detail: "",
      label: "Hunt",
      tone: "neutral",
    };
  }

  if (status === "search_queued" || status === "searching") {
    return {
      kind: "call_off",
      headline: headlineForStatus(status, statusMessage),
      detail: "",
      label: "Call it off",
      tone: "info",
    };
  }

  if (status === "queued" || status === "downloading") {
    const progress =
      filesDone !== null && filesTotal !== null && filesTotal > 0
        ? `${filesDone} of ${filesTotal} ${filesTotal === 1 ? "track" : "tracks"}`
        : "";
    return {
      kind: "cancel",
      headline: headlineForStatus(status, statusMessage),
      detail: progress,
      label: "Cancel",
      tone: "info",
    };
  }

  if (status === "downloaded") {
    if (hasIncompleteAlbum) {
      return {
        kind: "compare",
        headline: "Still missing tracks",
        detail: candidateNote ?? "Part of the album is in your library; hunt or compare to fill the gaps.",
        label: "Compare",
        tone: "warn",
      };
    }
    // The album's own length, when it is known, is what makes a short album visible: "1 of 3 tracks" rather
    // than "1 track", which sounds complete. When the length is unknown there is no way to tell whether the
    // file count on disk is the whole album, so the row warns without a denominator instead of claiming done.
    // A peer's file count is never the denominator: another edition's folder would make a three-track 7"
    // look complete at five.
    const known = coveredTracks !== null;
    const short = known && (albumTracks === null || coveredTracks < albumTracks);
    // A complete album is the normal case and its length says nothing worth a fraction: "3 tracks", not
    // "3 of 3 tracks". So does a count with no denominator. Only a known gap earns the fraction.
    const gapKnown = coveredTracks !== null && albumTracks !== null && coveredTracks < albumTracks;
    const detail = gapKnown
      ? `${coveredTracks} of ${albumTracks} tracks`
      : coveredTracks !== null
        ? pluralOf(coveredTracks, "track")
        : inLibraryDetail(filesDone, filesTotal);
    // The row used to offer "Open folder" over a gap: the one action that does not address it. When a source
    // still holds the missing tracks, the row offers to fetch them. The label stays short because the action
    // column is a fixed 136px and a longer string is clipped at both ends; the count is already in the detail.
    if (gapKnown && canFillGap) {
      return {
        kind: "fill_gap",
        headline: "In library",
        detail,
        label: "Download missing",
        tone: "warn",
      };
    }
    return {
      kind: libraryPath !== null ? "open_folder" : "none",
      headline: "In library",
      detail,
      label: libraryPath !== null ? "Open folder" : "",
      tone: short ? "warn" : "ok",
    };
  }

  return {
    kind: "none",
    headline: headlineForStatus(status, statusMessage),
    detail: statusMessage ?? "",
    label: "",
    tone: "neutral",
  };
};
