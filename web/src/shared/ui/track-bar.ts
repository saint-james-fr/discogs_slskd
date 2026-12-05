/** Where a track stands, in the order the bar paints them. */
export type TrackBarTone = "filed" | "found" | "downloading" | "remaining";

export type TrackBarSegment = {
  tone: TrackBarTone;
  value: number;
};

/** One legend line: the swatch's tone, the count, and the short name under the bar's tooltip. */
export type TrackBarLegendItem = {
  tone: TrackBarTone | "unwanted";
  value: number;
  label: string;
};
