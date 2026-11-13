import type { ReleaseStatus } from "../../src/db/schema.ts";
import type { InboxLane } from "../../src/releases/inbox-lanes.ts";
import type { SortKey } from "../../src/releases/list-releases.ts";

export type SortOption = { value: SortKey; label: string };

const byArtist: SortOption = { value: "artist", label: "Artist" };
const byTitle: SortOption = { value: "title", label: "Title" };
const byYear: SortOption = { value: "year", label: "Year" };
const byDiscogsAdded: SortOption = { value: "added", label: "Added to Discogs" };
const byInLibrary: SortOption = { value: "in_library", label: "Recently added" };
const bySearched: SortOption = { value: "searched", label: "Last searched" };
const byUpdated: SortOption = { value: "updated", label: "Last updated" };

export const sortOptionsForLibrary = (): SortOption[] => [
  byArtist,
  byTitle,
  byYear,
  byInLibrary,
  byDiscogsAdded,
  bySearched,
];

export const sortOptionsForHuntQueue = (): SortOption[] => [bySearched, byUpdated, byArtist, byTitle];

export const sortOptionsForTransfers = (status: ReleaseStatus | "all"): SortOption[] => [
  {
    value: "updated",
    label: status === "failed" ? "Last failed" : "Recently active",
  },
  byArtist,
  byTitle,
];

const needsYouFailedSort: SortOption = { value: "updated", label: "Last failed" };
const needsYouSearchSort: SortOption = { value: "searched", label: "Last searched" };

export const sortOptionsForNeedsYou = (lane: InboxLane): SortOption[] => {
  switch (lane) {
    case "search_failed":
      return [needsYouSearchSort, { value: "updated", label: "Last stopped" }, byArtist, byTitle];
    case "searched_no_match":
      return [needsYouSearchSort, byUpdated, byArtist, byTitle];
    case "download_gave_up":
    case "handling":
      return [needsYouFailedSort, bySearched, byArtist, byTitle];
    case "library":
      return [needsYouFailedSort, bySearched, byArtist, byTitle];
    case "contested":
    case "below_floor":
    case "incomplete_album":
      return [needsYouSearchSort, byUpdated, byArtist, byTitle];
  }
};

export const defaultSortForHuntQueue = (): SortKey => "searched";

export const defaultSortForTransfers = (): SortKey => "updated";

export const defaultSortForNeedsYou = (lane: InboxLane): SortKey => {
  switch (lane) {
    case "search_failed":
    case "searched_no_match":
    case "contested":
    case "below_floor":
    case "incomplete_album":
      return "searched";
    case "download_gave_up":
    case "handling":
    case "library":
      return "updated";
  }
};
