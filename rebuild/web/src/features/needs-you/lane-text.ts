import type { NeedsYouView } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

/** A lane as the page shows it: what it means, how it reads, and whether it rings the badge. */
export type LaneInfo = {
  label: string;
  tone: PillTone;
  /** The reason, said as the thing to fix rather than the symptom. */
  why: string;
  /** Whether it counts toward the sidebar badge. "Searched, no match" is information. */
  badge: boolean;
  /** The empty state, in this lane's own words: what being empty here actually means. */
  emptyTitle: string;
  empty: string;
};

/**
 * The seven lanes, in the order the rail lists them: what is broken and blocking first, then what wants a choice,
 * then what is only information. The order is the reference app's, and it is the cost of leaving each one undone.
 */
export const LANE_ORDER = [
  "cant_file",
  "contested",
  "incomplete_album",
  "out_of_retries",
  "search_stopped",
  "under_your_floor",
  "not_found_yet",
] as const;

export type LaneName = (typeof LANE_ORDER)[number];

export const lanes: Record<LaneName, LaneInfo> = {
  cant_file: {
    label: "Could not file",
    tone: "bad",
    why: "Downloaded, but the library folder could not be written. Another retry cannot fix the path.",
    badge: true,
    emptyTitle: "Everything is filed",
    empty: "Every finished download made it into your library.",
  },
  contested: {
    label: "Sources disagree",
    tone: "warn",
    why: "The best-sounding copy and the most complete one are different folders. Open a release to compare.",
    badge: true,
    emptyTitle: "Nothing to compare",
    empty: "No release is waiting on you to choose between two sources.",
  },
  incomplete_album: {
    label: "Incomplete tracklist",
    tone: "warn",
    why: "Part of the album is here. The rest is on a tracklist you can still finish, or on a short folder copy.",
    badge: true,
    emptyTitle: "No incomplete tracklists",
    empty:
      "Every album in your library matches its Discogs tracklist, or you dismissed the ones you did not want to finish.",
  },
  out_of_retries: {
    label: "Out of retries",
    tone: "bad",
    why: "The app spent its automatic retries on these tracks. Retry one, or hunt another source.",
    badge: true,
    emptyTitle: "Nothing stuck",
    empty: "No download has run out of retries.",
  },
  search_stopped: {
    label: "Search stopped",
    tone: "bad",
    why: "A search did not finish. Fix the query, or hunt again when the engine is back.",
    badge: true,
    emptyTitle: "No stopped searches",
    empty: "Every search finished without a problem.",
  },
  under_your_floor: {
    label: "Under your floor",
    tone: "warn",
    why: "The only copies are below your quality floor. Hunting goes on in the background.",
    badge: true,
    emptyTitle: "Nothing under your floor",
    empty: "Every source found so far meets the quality you asked for.",
  },
  not_found_yet: {
    label: "Searched, no match",
    tone: "neutral",
    why: "Searched several times with nothing usable. The app keeps trying, less and less often.",
    badge: false,
    emptyTitle: "No unmatched searches",
    empty: "Every hunted release either landed in your library or still has work to do.",
  },
};

export const isLaneName = (value: string): value is LaneName =>
  (LANE_ORDER as readonly string[]).includes(value);

/** The lanes a view actually has, in the order the page offers them. */
export const presentLanes = (view: NeedsYouView): LaneName[] =>
  LANE_ORDER.filter((lane) => countForLane(view, lane) > 0);

/** One lane's count, from the same read the rows come from, so a tab and its list can never disagree. */
export const countForLane = (view: NeedsYouView, lane: LaneName): number => {
  switch (lane) {
    case "cant_file":
      return view.cantFile;
    case "contested":
      return view.contested;
    case "incomplete_album":
      return view.incompleteAlbum;
    case "out_of_retries":
      return view.outOfRetries;
    case "search_stopped":
      return view.searchStopped;
    case "under_your_floor":
      return view.underYourFloor;
    case "not_found_yet":
      return view.notFoundYet;
  }
};

/** A row as one lane's page shows it: the release, and the tracks that put it in this lane. */
export type LaneRow = { release: number; artist: string; title: string; tracks: string[] };

export const rowsForLane = (view: NeedsYouView, lane: LaneName): LaneRow[] =>
  view.rows.flatMap((row) => {
    const tracks = row.lanes
      .filter((entry) => entry.lane === lane)
      .map((entry) => entry.track)
      .filter((track): track is string => track !== null);
    // A lane about the release itself ("could not file", "sources disagree") names no track; one about tracks
    // needs at least one, so a release is listed once per lane rather than once per entry.
    const inLane = row.lanes.some((entry) => entry.lane === lane);
    return inLane && (tracks.length > 0 || lane === "cant_file" || lane === "contested")
      ? [{ release: row.release, artist: row.artist, title: row.title, tracks }]
      : [];
  });

/** "2 tracks: A1, B2" when the lane is per-track, nothing when it is about the release. */
export const trackLine = (row: LaneRow) => {
  if (row.tracks.length === 0) {
    return "";
  }
  const count = row.tracks.length;
  return `${String(count)} ${count === 1 ? "track" : "tracks"}: ${row.tracks.join(", ")}`;
};

/** The lane a visitor lands on when they open Needs you without naming one: the first that has anything. */
export const defaultLane = (view: NeedsYouView): LaneName => presentLanes(view)[0] ?? "contested";
