import type { ReleaseRow } from "@/shared/ipc";
import type { TrackBarLegendItem, TrackBarSegment, TrackBarTone } from "@/shared/ui/track-bar";

/** What the row's bar paints and how it reads aloud. */
export type TrackBar = {
  segments: TrackBarSegment[];
  /** Every track of the release; the buckets the bar leaves unpainted stay rail. */
  total: number;
  label: string;
  /** The tooltip under the bar: one line per category. Empty for an empty rail, so hovering says nothing. */
  legend: TrackBarLegendItem[];
};

const TONE_LABEL = {
  filed: "Filed",
  found: "Found",
  downloading: "Downloading",
  remaining: "To find",
  unwanted: "Not wanted",
} as const satisfies Record<TrackBarTone | "unwanted", string>;

/** The bar only paints releases the app is working on, plus a partly filed one. Skipped and never hunted stay empty. */
const isTracked = (release: ReleaseRow): boolean => {
  switch (release.status) {
    case "complete":
    case "transferring":
    case "candidates_found":
    case "hunting":
      return true;
    case "not_hunted":
      return release.progress.filed > 0;
    case "nothing_wanted":
    case "no_tracks":
      return false;
    default: {
      const unhandled: never = release.status;
      return unhandled;
    }
  }
};

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

const legendItem = (tone: TrackBarTone | "unwanted", value: number): TrackBarLegendItem | null =>
  value > 0 ? { tone, value, label: TONE_LABEL[tone] } : null;

const legendOf = (release: ReleaseRow, tones: readonly (TrackBarTone | "unwanted")[]) =>
  tones
    .map((tone) => legendItem(tone, release.progress[tone]))
    .filter((item): item is TrackBarLegendItem => item !== null);

const describe = (legend: readonly TrackBarLegendItem[]): string =>
  legend.length === 0
    ? "No tracks"
    : legend.map((item) => `${plural(item.value, "track", "tracks")} ${item.label.toLowerCase()}`).join(", ");

/** The bucket names in the order the bar paints them; the tooltip reads the same order. */
const TRACKED_TONES = ["filed", "found", "downloading", "remaining", "unwanted"] as const;
/** A partly filed release nobody hunted shows what is on disk and what was unticked, never the search to come. */
const PARTIAL_TONES = ["filed", "unwanted"] as const;

/**
 * The release's track bar: filed (done), found above the floor (ready), downloading, then what still has to be
 * found, and the unticked remainder the rail keeps. A hunt that has not started paints only what is on disk, so
 * the bar never invents progress.
 */
export const trackBar = (release: ReleaseRow): TrackBar => {
  const { progress } = release;
  const total =
    progress.filed + progress.found + progress.downloading + progress.remaining + progress.unwanted;
  if (!isTracked(release)) {
    const label =
      release.status === "nothing_wanted"
        ? "Skipped"
        : release.status === "no_tracks"
          ? "No tracklist"
          : "Never hunted";
    // An empty rail has nothing to explain: never hunted, skipped and no tracklist all hover quiet.
    return { segments: [], total, label, legend: [] };
  }
  // A partly filed release that was never hunted shows what is on disk; the rest is not a hunt gone wrong.
  const partial = release.status === "not_hunted";
  const legend = legendOf(release, partial ? PARTIAL_TONES : TRACKED_TONES);
  const painted: TrackBarTone[] = partial ? ["filed"] : ["filed", "found", "downloading", "remaining"];
  return {
    segments: painted.map((tone) => ({ tone, value: progress[tone] })).filter((segment) => segment.value > 0),
    total,
    label: describe(legend),
    legend,
  };
};
