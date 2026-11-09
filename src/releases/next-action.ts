import type { ReleaseStatus } from "../db/schema.ts";
import { FAILURE_KIND, type FailureKind } from "./failure-kind.ts";
import { FAILURE_REASON, type FailureReason } from "./failure-reason.ts";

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
      return "Waiting for the peer";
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
        detail: "Neither source is perfect — compare before you take one.",
        label: "Compare",
        tone: "warn",
      };
    }
    if (allCandidatesBelowFloor) {
      return {
        kind: "take_anyway",
        headline: "Under your floor",
        detail: "Only sources below your quality floor were offered.",
        label: "Take anyway",
        tone: "warn",
      };
    }
    return {
      kind: "take_copy",
      headline: "A source is ready",
      detail: hasCandidates ? "A complete source is waiting." : "",
      label: "Take this source",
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
        detail: statusMessage ?? "Finished download could not be moved into the library.",
        label: "See details",
        tone: "bad",
      };
    }
    const isSearch = failureKind === FAILURE_KIND.search;
    const shortHeadline = isSearch ? "Search stopped" : "Download stopped";
    return {
      kind: isSearch ? "fix_terms" : "try_peer",
      headline: shortHeadline,
      detail: statusMessage ?? (isSearch ? "Change the terms and hunt again." : "Try another peer or hunt again."),
      label: isSearch ? "Fix the terms" : "Try another peer",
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
      filesDone !== null && filesTotal !== null && filesTotal > 0 ? `${filesDone} of ${filesTotal} files` : "";
    return {
      kind: "cancel",
      headline: headlineForStatus(status, statusMessage),
      detail: progress,
      label: "Cancel",
      tone: "info",
    };
  }

  if (status === "downloaded") {
    const inLibrary =
      filesTotal !== null && filesDone !== null && filesTotal > 0
        ? `${filesDone} of ${filesTotal} files in library`
        : "In library";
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
