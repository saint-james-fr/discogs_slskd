import type { InboxCounts, InboxLane } from "../../src/releases/inbox-lanes.ts";
import type { IconName } from "./icons.ts";
import type { StatusTone } from "./status-labels.ts";

export type NeedsYouLaneConfig = {
  lane: InboxLane;
  label: string;
  icon: IconName;
  tone: StatusTone;
  hint: string;
  rowClick: "review" | "resolve";
  empty: string;
};

export const NEEDS_YOU_LANES: NeedsYouLaneConfig[] = [
  {
    lane: "library",
    label: "Library move failed",
    icon: "alert",
    tone: "failed",
    hint: "Finished downloads could not be moved into your library folder.",
    rowClick: "review",
    empty: "Nothing is blocked on the library folder.",
  },
  {
    lane: "contested",
    label: "Sources disagree",
    icon: "sliders",
    tone: "attention",
    hint: "Compare sources before you take one. There is no safe bulk action here.",
    rowClick: "resolve",
    empty: "No sources need a side-by-side choice.",
  },
  {
    lane: "below_floor",
    label: "Under your floor",
    icon: "minus-circle",
    tone: "attention",
    hint: "Only sources below your quality floor were offered. Hunt again for better ones, or take one anyway.",
    rowClick: "review",
    empty: "Nothing is waiting below your quality floor.",
  },
  {
    lane: "search_failed",
    label: "Search errored",
    icon: "search",
    tone: "failed",
    hint: "Fix the search terms and hunt again.",
    rowClick: "review",
    empty: "No searches are waiting on new terms.",
  },
  {
    lane: "download_gave_up",
    label: "Download gave up",
    icon: "x-circle",
    tone: "failed",
    hint: "Auto-retry spent its attempts. Retry by hand or hunt for another source.",
    rowClick: "review",
    empty: "No downloads are waiting on you after auto-retry stopped.",
  },
];

export const countForNeedsYouLane = (counts: InboxCounts, lane: InboxLane): number => {
  switch (lane) {
    case "library":
      return counts.library;
    case "contested":
      return counts.contested;
    case "below_floor":
      return counts.below_floor;
    case "search_failed":
      return counts.search_failed;
    case "download_gave_up":
      return counts.download_gave_up;
    default:
      return 0;
  }
};

export const defaultNeedsYouLane = (counts: InboxCounts): InboxLane => {
  for (const config of NEEDS_YOU_LANES) {
    if (countForNeedsYouLane(counts, config.lane) > 0) return config.lane;
  }
  return "contested";
};

export const needsYouLaneLabel = (lane: InboxLane): string =>
  NEEDS_YOU_LANES.find((entry) => entry.lane === lane)?.label ?? "Needs you";
