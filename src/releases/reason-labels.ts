import { RELEASE_STATUS, type ReleaseStatus } from "../db/schema.ts";

// Why a control is unavailable, in words a person reads. Kept in one place so a row, a panel and a tooltip
// cannot disagree, and so no surface can leak an internal status name the way `Status is downloaded` did.
// The reason stays machine-readable (a stable key) while the sentence is what gets shown.

export const BLOCK_REASON = {
  not_in_collection: "not_in_collection",
  in_bulk_retry: "in_bulk_retry",
  in_bulk_download: "in_bulk_download",
  busy_search_queued: "busy_search_queued",
  busy_search_queued_auto: "busy_search_queued_auto",
  busy_searching: "busy_searching",
  busy_queued: "busy_queued",
  busy_downloading: "busy_downloading",
  nothing_to_download: "nothing_to_download",
  wait_for_sources: "wait_for_sources",
  open_the_source: "open_the_source",
  cannot_hunt_in_library: "cannot_hunt_in_library",
  nothing_stopped: "nothing_stopped",
  not_huntable: "not_huntable",
} as const;

export type BlockReason = (typeof BLOCK_REASON)[keyof typeof BLOCK_REASON];

const SENTENCES: Record<BlockReason, string> = {
  not_in_collection: "This release is not in your collection.",
  in_bulk_retry: "Already waiting in a bulk retry.",
  in_bulk_download: "Already waiting in a bulk download.",
  busy_search_queued: "Queued for search.",
  busy_search_queued_auto: "Queued for search, by auto-hunt.",
  busy_searching: "Searching Soulseek now.",
  busy_queued: "Waiting to start downloading.",
  busy_downloading: "Downloading now.",
  nothing_to_download: "Every file this source has is already in your library.",
  wait_for_sources: "Hunt it first; there is no source to download yet.",
  open_the_source: "Open a source below to pick the files you are missing.",
  cannot_hunt_in_library: "Hunt again from a release that is not already in your library.",
  nothing_stopped: "Only a release that stopped can be started again.",
  not_huntable: "This release is not ready to be hunted.",
};

export const blockReasonSentence = (reason: BlockReason): string => SENTENCES[reason];

// The busy sentence for a status, or null when the status is not one that blocks work.
export const busyBlockReason = (
  status: ReleaseStatus,
  autoRetryCount: number | undefined,
  onHandlingView: boolean,
): BlockReason | null => {
  switch (status) {
    case RELEASE_STATUS.search_queued:
      return onHandlingView && (autoRetryCount ?? 0) > 0
        ? BLOCK_REASON.busy_search_queued_auto
        : BLOCK_REASON.busy_search_queued;
    case RELEASE_STATUS.searching:
      return BLOCK_REASON.busy_searching;
    case RELEASE_STATUS.queued:
      return BLOCK_REASON.busy_queued;
    case RELEASE_STATUS.downloading:
      return BLOCK_REASON.busy_downloading;
    default:
      return null;
  }
};
