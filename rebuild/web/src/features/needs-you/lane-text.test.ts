import { describe, expect, it } from "vitest";

import type { NeedsYouView } from "@/shared/ipc";

import {
  countForLane,
  defaultLane,
  isLaneName,
  LANE_ORDER,
  lanes,
  presentLanes,
  rowsForLane,
  trackLine,
} from "./lane-text";

const view = (overrides: Partial<NeedsYouView> = {}): NeedsYouView => ({
  rows: [],
  badge: 0,
  cantFile: 0,
  contested: 0,
  incompleteAlbum: 0,
  outOfRetries: 0,
  searchStopped: 0,
  underYourFloor: 0,
  notFoundYet: 0,
  ...overrides,
});

describe("needs you lanes", () => {
  it("offers only the lanes that have something, in the cost-of-leaving order", () => {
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
    expect(presentLanes(view({ searchStopped: 1, cantFile: 2, contested: 1 }))).toEqual([
      "cant_file",
      "contested",
      "search_stopped",
    ]);
  });

  it("knows the seven lanes and refuses anything else", () => {
    expect(LANE_ORDER).toHaveLength(7);
    for (const lane of LANE_ORDER) {
      expect(lanes[lane].label).not.toBe("");
      expect(lanes[lane].empty).not.toBe("");
    }
    expect(isLaneName("contested")).toBe(true);
    expect(isLaneName("nope")).toBe(false);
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
          lanes: [
            { lane: "cant_file", track: null },
            { lane: "contested", track: null },
          ],
        },
      ],
      cantFile: 1,
      contested: 1,
      badge: 1,
    });

    for (const lane of ["cant_file", "contested"] as const) {
      const rows = rowsForLane(unfilable, lane);
      expect(rows).toHaveLength(1);
      const only = rows[0];
      expect(only && trackLine(only)).toBe("");
    }
  });

  it("says how many tracks, and which, in one line", () => {
    expect(trackLine({ release: 1, artist: "", title: "", tracks: ["A2"] })).toBe("1 track: A2");
    expect(trackLine({ release: 1, artist: "", title: "", tracks: ["A2", "B1"] })).toBe("2 tracks: A2, B1");
  });

  it("counts every lane but the informational one toward the badge", () => {
    for (const lane of LANE_ORDER) {
      expect(lanes[lane].badge).toBe(lane !== "not_found_yet");
    }
  });

  it("reads one count per lane from the view", () => {
    const counted = view({
      cantFile: 1,
      contested: 2,
      incompleteAlbum: 3,
      outOfRetries: 4,
      searchStopped: 5,
      underYourFloor: 6,
      notFoundYet: 7,
      badge: 21,
    });
    expect(LANE_ORDER.map((lane) => countForLane(counted, lane))).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("lands on the first lane that has anything, and on a real lane when nothing does", () => {
    expect(defaultLane(view({ notFoundYet: 1, contested: 2 }))).toBe("contested");
    expect(isLaneName(defaultLane(view()))).toBe(true);
  });
});
