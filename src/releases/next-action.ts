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
    // "8 of 8 tracks" is the normal case and says nothing; the count alone is the fact worth showing. A short
    // release is the exception, and there the fraction is the point.
    const inLibrary =
      filesTotal !== null && filesDone !== null && filesTotal > 0
        ? filesDone === filesTotal
          ? `${filesTotal} ${filesTotal === 1 ? "track" : "tracks"}`
          : `${filesDone} of ${filesTotal} tracks`
        : "";
    return {
      kind: libraryPath !== null ? "open_folder" : "none",
      headline: "In library",
      detail: inLibrary,
      label: libraryPath !== null ? "Open folder" : "",
      tone: "ok",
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
