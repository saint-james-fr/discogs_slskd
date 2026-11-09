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

export const STATUS_ICONS: Record<ReleaseStatus, IconName> = {
  not_searched: "crosshair",
  search_queued: "clock",
  searching: "search",
  candidates_found: "list",
  queued: "clock",
  downloading: "download",
  downloaded: "check",
  no_good_match: "minus-circle",
  failed: "x-circle",
};

// A file's download state reads with the same label, colour and icon as the release it belongs to, except a
// superseded file: a copy replaced by another source. It is neither done nor failed, so it reads as neutral.
export type DownloadStatePill = { label: string; tone: StatusTone; icon: IconName };

export const DOWNLOAD_STATE_PILL: Record<DownloadState, DownloadStatePill> = {
  queued: { label: STATUS_LABELS.queued, tone: STATUS_TONES.queued, icon: STATUS_ICONS.queued },
  downloading: { label: STATUS_LABELS.downloading, tone: STATUS_TONES.downloading, icon: STATUS_ICONS.downloading },
  completed: { label: STATUS_LABELS.downloaded, tone: STATUS_TONES.downloaded, icon: STATUS_ICONS.downloaded },
  failed: { label: STATUS_LABELS.failed, tone: STATUS_TONES.failed, icon: STATUS_ICONS.failed },
  superseded: { label: "Replaced by another peer", tone: "neutral", icon: "minus-circle" },
};
