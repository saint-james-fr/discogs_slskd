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
  unverified: 0,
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
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "under_your_floor", track: "A2" }],
        },
      ],
      underYourFloor: 1,
      badge: 1,
    });

    expect(presentLanes(only)).toEqual(["under_your_floor"]);
    expect(presentLanes(view())).toEqual([]);
    expect(
      presentLanes(
        view({
          rows: [
            {
              release: 1,
              artist: "A",
              title: "1",
              thumbUrl: null,
              lastSearchedAt: null,
              lanes: [{ lane: "search_stopped", track: null }],
            },
            {
              release: 2,
              artist: "A",
              title: "2",
              thumbUrl: null,
              lastSearchedAt: null,
              lanes: [{ lane: "cant_file", track: null }],
            },
            {
              release: 3,
              artist: "A",
              title: "3",
              thumbUrl: null,
              lastSearchedAt: null,
              lanes: [{ lane: "contested", track: null }],
            },
          ],
        }),
      ),
    ).toEqual(["cant_file", "contested", "search_stopped"]);
  });

  it("knows the eight lanes and refuses anything else", () => {
    expect(LANE_ORDER).toHaveLength(8);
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
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [
            { lane: "under_your_floor", track: "A2" },
            { lane: "under_your_floor", track: "B1" },
            { lane: "not_found_yet", track: "A3" },
          ],
        },
      ],
    });

    expect(rowsForLane(both, "under_your_floor")).toEqual([
      {
        release: 1,
        artist: "Broadcast",
        title: "Tender Buttons",
        thumbUrl: null,
        lastSearchedAt: null,
        tracks: ["A2", "B1"],
      },
    ]);
    expect(rowsForLane(both, "not_found_yet")).toEqual([
      {
        release: 1,
        artist: "Broadcast",
        title: "Tender Buttons",
        thumbUrl: null,
        lastSearchedAt: null,
        tracks: ["A3"],
      },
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
          thumbUrl: null,
          lastSearchedAt: null,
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
    expect(
      trackLine({ release: 1, artist: "", title: "", thumbUrl: null, lastSearchedAt: null, tracks: ["A2"] }),
    ).toBe("1 track: A2");
    expect(
      trackLine({
        release: 1,
        artist: "",
        title: "",
        thumbUrl: null,
        lastSearchedAt: null,
        tracks: ["A2", "B1"],
      }),
    ).toBe("2 tracks: A2, B1");
  });

  it("says how long ago the informational lane last tried", () => {
    const row = {
      release: 1,
      artist: "Broadcast",
      title: "Tender Buttons",
      thumbUrl: null,
      lastSearchedAt: Date.now() - 3 * 60 * 60_000,
      tracks: ["B2"],
    };

    expect(trackLine(row, "not_found_yet")).toBe("1 track: B2 · last tried 3 h ago");
    expect(trackLine(row, "under_your_floor")).toBe("1 track: B2");
  });

  it("counts every lane but the informational one toward the badge", () => {
    for (const lane of LANE_ORDER) {
      expect(lanes[lane].badge).toBe(lane !== "not_found_yet");
    }
  });

  it("reads one count per lane from the rows it lists", () => {
    const counted = view({
      rows: [
        {
          release: 1,
          artist: "A",
          title: "1",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "cant_file", track: null }],
        },
        {
          release: 2,
          artist: "A",
          title: "2",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "contested", track: null }],
        },
        {
          release: 3,
          artist: "A",
          title: "3",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "incomplete_album", track: null }],
        },
        {
          release: 4,
          artist: "A",
          title: "4",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "out_of_retries", track: "A1" }],
        },
        {
          release: 5,
          artist: "A",
          title: "5",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "search_stopped", track: null }],
        },
        {
          release: 6,
          artist: "A",
          title: "6",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "under_your_floor", track: "A1" }],
        },
        {
          release: 7,
          artist: "A",
          title: "7",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "unverified", track: "A1" }],
        },
        {
          release: 8,
          artist: "A",
          title: "8",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "not_found_yet", track: "A1" }],
        },
      ],
    });
    expect(LANE_ORDER.map((lane) => countForLane(counted, lane))).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it("offers no tab for a lane whose counter has no row behind it", () => {
    // The reported bug: the counters said 1 while every row list was empty, so the tab had a number to click
    // and the page under it had nothing.
    const countedOnly = view({ incompleteAlbum: 1, badge: 1 });

    expect(presentLanes(countedOnly)).toEqual([]);
    expect(countForLane(countedOnly, "incomplete_album")).toBe(0);
    expect(isLaneName(defaultLane(countedOnly))).toBe(true);
  });

  it("lists an album-level lane that names no track", () => {
    const short = view({
      rows: [
        {
          release: 9,
          artist: "A",
          title: "Short",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "incomplete_album", track: null }],
        },
      ],
    });

    expect(rowsForLane(short, "incomplete_album")).toEqual([
      { release: 9, artist: "A", title: "Short", thumbUrl: null, lastSearchedAt: null, tracks: [] },
    ]);
    expect(presentLanes(short)).toEqual(["incomplete_album"]);
  });

  it("lands on the first lane that has a row, and on a real lane when nothing does", () => {
    const two = view({
      rows: [
        {
          release: 1,
          artist: "A",
          title: "1",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "not_found_yet", track: "A1" }],
        },
        {
          release: 2,
          artist: "A",
          title: "2",
          thumbUrl: null,
          lastSearchedAt: null,
          lanes: [{ lane: "contested", track: null }],
        },
      ],
    });
    expect(defaultLane(two)).toBe("contested");
    // Counters alone land nowhere: a lane with no row is a count with nothing behind it.
    expect(defaultLane(view({ notFoundYet: 1, contested: 2 }))).toBe("contested");
    expect(isLaneName(defaultLane(view()))).toBe(true);
  });
});
