import type { NeedsYouView } from "@/shared/ipc";
import type { PillTone } from "@/shared/ui/UiPill.vue";

/** A lane as the page shows it: what it means, how it reads, and whether it rings the badge. */
export type LaneInfo = {
  label: string;
  tone: PillTone;
  /** The reason, said as the thing to fix rather than the symptom. */
  why: string;
  /** Whether it counts toward the sidebar badge. "Not found yet" is information. */
  badge: boolean;
};

export const lanes: Record<"cant_file" | "under_your_floor" | "not_found_yet", LaneInfo> = {
  cant_file: {
    label: "Can't file",
    tone: "bad",
    why: "The library folder could not be written. Another retry cannot fix the path.",
    badge: true,
  },
  under_your_floor: {
    label: "Under your floor",
    tone: "warn",
    why: "The only copies are below your quality floor. Hunting goes on in the background.",
    badge: true,
  },
  not_found_yet: {
    label: "Not found yet",
    tone: "neutral",
    why: "Searched several times with nothing usable. The app keeps trying, less and less often.",
    badge: false,
  },
};

export type LaneName = keyof typeof lanes;

/** The lanes a view actually has, in the order the page offers them. */
export const presentLanes = (view: NeedsYouView): LaneName[] =>
  (["cant_file", "under_your_floor", "not_found_yet"] as const).filter((lane) =>
    view.rows.some((row) => row.lanes.some((entry) => entry.lane === lane)),
  );

/** A row as one lane's tab shows it: the release, and the tracks that put it in this lane. */
export type LaneRow = { release: number; artist: string; title: string; tracks: string[] };

export const rowsForLane = (view: NeedsYouView, lane: LaneName): LaneRow[] =>
  view.rows.flatMap((row) => {
    const tracks = row.lanes
      .filter((entry) => entry.lane === lane)
      .map((entry) => entry.track)
      .filter((track): track is string => track !== null);
    // A lane about the release itself ("can't file") names no track; one about tracks needs at least one.
    const inLane = row.lanes.some((entry) => entry.lane === lane);
    return inLane && (tracks.length > 0 || lane === "cant_file")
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
