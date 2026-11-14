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
  // Headline and body of the lane's empty state. Said in the lane's own words rather than one shared line.
  emptyTitle: string;
  empty: string;
};

// Labels match the headline a row shows for the same situation (src/releases/next-action.ts), so a release is
// never called one thing in the sidebar and another on its own row.
export const NEEDS_YOU_LANES: NeedsYouLaneConfig[] = [
  {
    lane: "library",
    label: "Could not file",
    icon: "alert",
    tone: "failed",
    hint: "Downloaded but could not move into your library folder.",
    rowClick: "review",
    emptyTitle: "Everything is filed",
    empty: "Every finished download made it into your library.",
  },
  {
    lane: "contested",
    label: "Sources disagree",
    icon: "sliders",
    tone: "attention",
    hint: "Best sound and most complete source differ. Open a row to compare.",
    rowClick: "resolve",
    emptyTitle: "Nothing to compare",
    empty: "No release is waiting on you to choose between two sources.",
  },
  {
    lane: "incomplete_album",
    label: "Incomplete tracklist",
    icon: "list",
    tone: "attention",
    hint: "Albums in your library missing part of their Discogs tracklist. Open one to see the missing positions and hunt only those.",
    rowClick: "resolve",
    emptyTitle: "No incomplete tracklists",
    empty:
      "Every album in your library matches its Discogs tracklist, or you dismissed the ones you did not want to finish.",
  },
  {
    lane: "below_floor",
    label: "Under your floor",
    icon: "minus-circle",
    tone: "attention",
    hint: "Every source is below your quality floor. Hunt again or take one anyway.",
    rowClick: "review",
    emptyTitle: "Nothing under your floor",
    empty: "Every source found so far meets the quality you asked for.",
  },
  {
    lane: "search_failed",
    label: "Search stopped",
    icon: "search",
    tone: "failed",
    hint: "Search did not finish. Edit the query and hunt again.",
    rowClick: "review",
    emptyTitle: "No stopped searches",
    empty: "Every search finished without a problem.",
  },
  {
    lane: "download_gave_up",
    label: "Out of retries",
    icon: "x-circle",
    tone: "failed",
    hint: "Out of automatic retries. Retry or hunt another source.",
    rowClick: "review",
    emptyTitle: "Nothing stuck",
    empty: "No download has run out of retries.",
  },
  {
    lane: "searched_no_match",
    label: "Searched, no match",
    icon: "search",
    tone: "neutral",
    hint: "Hunted, no source matched.",
    rowClick: "review",
    emptyTitle: "No unmatched searches",
    empty: "Every hunted release either landed in your library or still has work to do.",
  },
];

// The lane is one table: its count is every row the page lists (backlog plus the shorts shown below them), so the
// rail never says "1" beside a page of rows. Counted as the sum the server already computed for both halves.
export const railCountForNeedsYouLane = (counts: InboxCounts, lane: InboxLane): number => {
  if (lane === "incomplete_album") return counts.incomplete_album + counts.incomplete_album_addable;
  return countForNeedsYouLane(counts, lane);
};

export const countForNeedsYouLane = (counts: InboxCounts, lane: InboxLane): number => {
  switch (lane) {
    case "library":
      return counts.library;
    case "contested":
      return counts.contested;
    case "below_floor":
      return counts.below_floor;
    case "incomplete_album":
      return counts.incomplete_album;
    case "search_failed":
      return counts.search_failed;
    case "download_gave_up":
      return counts.download_gave_up;
    case "searched_no_match":
      return counts.searched_no_match;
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
