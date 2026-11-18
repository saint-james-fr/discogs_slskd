import { describe, expect, it } from "vitest";

import type { NeedsYouView } from "@/shared/ipc";

import { lanes, presentLanes, rowsForLane, trackLine } from "./lane-text";

const view = (overrides: Partial<NeedsYouView> = {}): NeedsYouView => ({
  rows: [],
  badge: 0,
  cantFile: 0,
  underYourFloor: 0,
  notFoundYet: 0,
  ...overrides,
});

describe("needs you lanes", () => {
  it("offers only the lanes that have something, in order", () => {
    const only = view({
      rows: [
        {
          release: 1,
          artist: "Broadcast",
          title: "Tender Buttons",
          lanes: [{ lane: "under_your_floor", track: "A2" }],
        },
      ],
      underYourFloor: 1,
      badge: 1,
    });

    expect(presentLanes(only)).toEqual(["under_your_floor"]);
    expect(presentLanes(view())).toEqual([]);
  });

  it("groups a release's tracks under its lane", () => {
    const both = view({
      rows: [
        {
          release: 1,
          artist: "Broadcast",
          title: "Tender Buttons",
          lanes: [
            { lane: "under_your_floor", track: "A2" },
            { lane: "under_your_floor", track: "B1" },
            { lane: "not_found_yet", track: "A3" },
          ],
        },
      ],
    });

    expect(rowsForLane(both, "under_your_floor")).toEqual([
      { release: 1, artist: "Broadcast", title: "Tender Buttons", tracks: ["A2", "B1"] },
    ]);
    expect(rowsForLane(both, "not_found_yet")).toEqual([
      { release: 1, artist: "Broadcast", title: "Tender Buttons", tracks: ["A3"] },
    ]);
    expect(rowsForLane(both, "cant_file")).toEqual([]);
  });

  it("lists a release-wide lane without naming a track", () => {
    const unfilable = view({
      rows: [
        {
          release: 4,
          artist: "Stereolab",
          title: "Dots and Loops",
          lanes: [{ lane: "cant_file", track: null }],
        },
      ],
      cantFile: 1,
      badge: 1,
    });

    const rows = rowsForLane(unfilable, "cant_file");
    expect(rows).toHaveLength(1);
    const only = rows[0];
    expect(only && trackLine(only)).toBe("");
  });

  it("says how many tracks, and which, in one line", () => {
    expect(trackLine({ release: 1, artist: "", title: "", tracks: ["A2"] })).toBe("1 track: A2");
    expect(trackLine({ release: 1, artist: "", title: "", tracks: ["A2", "B1"] })).toBe("2 tracks: A2, B1");
  });

  it("counts only the two decision lanes toward the badge", () => {
    expect(lanes.cant_file.badge).toBe(true);
    expect(lanes.under_your_floor.badge).toBe(true);
    expect(lanes.not_found_yet.badge).toBe(false);
  });
});
