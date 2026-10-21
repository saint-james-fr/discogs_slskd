import type { DownloadState, ReleaseStatus } from "../../src/db/schema.ts";
import type { IconName } from "./icons.ts";

// Record forces a label for every status, so adding a status fails to compile until it is labeled.
export const STATUS_LABELS: Record<ReleaseStatus, string> = {
  not_searched: "Not searched",
  search_queued: "Queued for search",
  searching: "Searching",
  candidates_found: "Candidates found",
  queued: "Queued",
  downloading: "Downloading",
  downloaded: "Downloaded",
  no_good_match: "No good match",
  failed: "Failed",
};

export const STATUS_ORDER = Object.keys(STATUS_LABELS) as ReleaseStatus[];

// Pale colour family per status. Matches the tone-* classes in styles.css.
export type StatusTone = "neutral" | "waiting" | "active" | "candidates" | "done" | "attention" | "failed";

export const STATUS_TONES: Record<ReleaseStatus, StatusTone> = {
  not_searched: "neutral",
  search_queued: "waiting",
  searching: "active",
  candidates_found: "candidates",
  queued: "waiting",
  downloading: "active",
  downloaded: "done",
  no_good_match: "attention",
  failed: "failed",
};

// A file's download state reads with the same label, colour and icon as the release it belongs to.
export const DOWNLOAD_STATE_STATUS: Record<DownloadState, ReleaseStatus> = {
  queued: "queued",
  downloading: "downloading",
  completed: "downloaded",
  failed: "failed",
};

export const STATUS_ICONS: Record<ReleaseStatus, IconName> = {
  not_searched: "dot",
  search_queued: "clock",
  searching: "search",
  candidates_found: "list",
  queued: "clock",
  downloading: "download",
  downloaded: "check",
  no_good_match: "minus-circle",
  failed: "x-circle",
};
