import { describe, expect, it } from "vitest";
import { ref } from "vue";

import type { TrackRow } from "@/shared/ipc";

import { isGap, useGapSelection } from "./use-gap-selection";

const track = (position: string, overrides: Partial<TrackRow> = {}): TrackRow => ({
  position,
  title: `Track ${position}`,
  durationSeconds: 200,
  wanted: true,
  filed: false,
  huntMisses: null,
  nextSearchAt: null,
  retryAttempts: null,
  nextRetryAt: null,
  ...overrides,
});

describe("gap selection", () => {
  it("counts only wanted, unfiled tracks", () => {
    const tracks = [
      track("A1", { filed: true }),
      track("A2"),
      track("A3", { wanted: false }),
      track("B1", { huntMisses: 2, nextSearchAt: 1 }),
    ];
    const gaps = tracks.filter(isGap);

    expect(gaps.map((row) => row.position)).toEqual(["A2", "B1"]);
  });

  it("selects and deselects, keeping tracklist order", () => {
    const selection = useGapSelection(() => [track("A1"), track("A2"), track("A3")]);

    selection.toggle("A3");
    selection.toggle("A1");

    expect(selection.pickedPositions.value).toEqual(["A1", "A3"]);
    expect(selection.pickedCount.value).toBe(2);
    expect(selection.allPicked.value).toBe(false);

    selection.toggle("A1");
    expect(selection.pickedPositions.value).toEqual(["A3"]);
  });

  it("selects every gap, then clears", () => {
    const selection = useGapSelection(() => [track("A1"), track("A2")]);
    expect(selection.allPicked.value).toBe(false);

    selection.toggleAll();
    expect(selection.allPicked.value).toBe(true);
    expect(selection.pickedCount.value).toBe(2);

    selection.toggleAll();
    expect(selection.pickedPositions.value).toEqual([]);
  });

  it("forgets a pick once the track is no longer a gap", () => {
    const tracks = ref([track("A1"), track("A2")]);
    const selection = useGapSelection(() => tracks.value);
    selection.toggleAll();

    // A notice says A1 filed: the view it reads from changes, then the page reconciles.
    tracks.value = [track("A1", { filed: true }), track("A2")];
    selection.reconcile();

    expect(selection.pickedPositions.value).toEqual(["A2"]);
  });

  it("has nothing to select on a complete release", () => {
    const selection = useGapSelection(() => [track("A1", { filed: true })]);
    expect(selection.count.value).toBe(0);
    selection.toggleAll();
    expect(selection.pickedCount.value).toBe(0);
    expect(selection.allPicked.value).toBe(false);
  });
});
