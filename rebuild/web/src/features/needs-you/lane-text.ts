import type { NeedsYouView } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

/** A lane as the page shows it: what it means, how it reads, and whether it rings the badge. */
export type LaneInfo = {
  label: string;
  tone: PillTone;
  /** The reason, said as the thing to fix rather than the symptom. */
  why: string;
  /** Whether it counts toward the sidebar badge. "No source" is information. */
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
  "unverified",
  "not_found_yet",
] as const;

export type LaneName = (typeof LANE_ORDER)[number];

export const lanes: Record<LaneName, LaneInfo> = {
  cant_file: {
    label: "Errored",
    tone: "bad",
    why: "A download or a library write failed in a way a retry cannot fix. Open the release and look at what happened.",
    badge: true,
    emptyTitle: "Nothing errored",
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
    why: "The app stopped after the automatic retries were spent. This is a stop, not an error: retry one, or hunt another source.",
    badge: true,
    emptyTitle: "Nothing stuck",
    empty: "No download has run out of retries.",
  },
  search_stopped: {
    label: "Search stopped",
    tone: "bad",
    why: "A search stopped before it learned anything. This is a stop, not an error: hunt again when the engine is back.",
    badge: true,
    emptyTitle: "No stopped searches",
    empty: "Every search finished without a problem.",
  },
  unverified: {
    label: "Unverified match",
    tone: "warn",
    why: "A source claims this track, but its title is only a fuzzy match. The app will not download it automatically.",
    badge: true,
    emptyTitle: "No unverified matches",
    empty: "Every source found so far names its tracks exactly.",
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
    label: "No source",
    tone: "neutral",
    why: "Searched several times with nothing usable. The app keeps trying, less and less often; the last try is shown on each row.",
    badge: false,
    emptyTitle: "Nothing without a source",
    empty: "Every hunted release either landed in your library or still has work to do.",
  },
};

export const isLaneName = (value: string): value is LaneName =>
  (LANE_ORDER as readonly string[]).includes(value);

/**
 * The lanes a view actually has, in the order the page offers them. Read from the rows, not the per-lane counters:
 * a counter can say 1 while no row is there to open (a lane entry naming no track it can list), and a tab that
 * offers a list with nothing behind it is worse than one that does not exist.
 */
export const presentLanes = (view: NeedsYouView): LaneName[] =>
  LANE_ORDER.filter((lane) => rowsForLane(view, lane).length > 0);

/** One lane's count, from the rows it lists, so a tab and its list can never disagree. */
export const countForLane = (view: NeedsYouView, lane: LaneName): number => rowsForLane(view, lane).length;

/** A row as one lane's page shows it: the release, and the tracks that put it in this lane. */
export type LaneRow = {
  release: number;
  artist: string;
  title: string;
  /** Carried through so the lane draws the same row as the library: art, then the record. */
  thumbUrl: string | null;
  /** When the release was last searched; the informational lane says how stale it is. */
  lastSearchedAt: number | null;
  tracks: string[];
};

/**
 * The lanes whose reason is about the release or the whole album, so their entries name no track. Every other lane
 * is about named tracks, and an entry with no track there would list a row with nothing to say.
 */
const TRACKLESS_LANES: ReadonlySet<LaneName> = new Set([
  "cant_file",
  "contested",
  "incomplete_album",
  "search_stopped",
]);

export const rowsForLane = (view: NeedsYouView, lane: LaneName): LaneRow[] =>
  view.rows.flatMap((row) => {
    const tracks = row.lanes
      .filter((entry) => entry.lane === lane)
      .map((entry) => entry.track)
      .filter((track): track is string => track !== null);
    // A lane that names a track needs one to list, so a release is listed once per lane rather than once per entry.
    // A lane about the release or the album ("could not file", "sources disagree", "incomplete tracklist") names no
    // track, so it is listed on its own: an entry the page could not show was a count with nothing behind it.
    const inLane = row.lanes.some((entry) => entry.lane === lane);
    return inLane && (tracks.length > 0 || TRACKLESS_LANES.has(lane))
      ? [
          {
            release: row.release,
            artist: row.artist,
            title: row.title,
            thumbUrl: row.thumbUrl,
            lastSearchedAt: row.lastSearchedAt,
            tracks,
          },
        ]
      : [];
  });

/** "2 tracks: A1, B2" when the lane is per-track, nothing when it is about the release. */
export const trackLine = (row: LaneRow, lane?: LaneName) => {
  const count = row.tracks.length;
  const tracks =
    count === 0 ? "" : `${String(count)} ${count === 1 ? "track" : "tracks"}: ${row.tracks.join(", ")}`;
  // The no-match lane is information, not a decision: say how long ago the app last tried.
  if (lane === "not_found_yet" && row.lastSearchedAt !== null) {
    return [tracks, `last tried ${ago(row.lastSearchedAt)}`].filter(Boolean).join(" · ");
  }
  return tracks;
};

/** "just now", "12 min ago", "3 h ago", "2 days ago": how stale a last search is. */
const ago = (at: number, now: number = Date.now()) => {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${String(minutes)} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return `${String(hours)} h ago`;
  }
  return `${String(Math.round(hours / 24))} days ago`;
};

/**
 * The lane a visitor lands on when they open Needs you without naming one: the first that has a row to show. No lane
 * has one when the library is empty, and then it does not matter which lane the address holds.
 */
export const defaultLane = (view: NeedsYouView): LaneName => presentLanes(view)[0] ?? "contested";
