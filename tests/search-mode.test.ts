import { describe, expect, it } from "vitest";

import { isSearchMode, SEARCH_MODE, SEARCH_MODE_OPTIONS, SEARCH_MODES } from "../src/search/search-mode.ts";

// Which kind of search the manual page runs. The page reads this value back from localStorage on load, so a typo in
// a stored value has to be rejected rather than turned into an invalid mode.
describe("search mode", () => {
  it("accepts the two modes and nothing else", () => {
    expect(isSearchMode("release")).toBe(true);
    expect(isSearchMode("track")).toBe(true);
    expect(isSearchMode("album")).toBe(false);
    expect(isSearchMode("")).toBe(false);
    expect(isSearchMode(undefined)).toBe(false);
    expect(isSearchMode(12)).toBe(false);
  });

  // A stored value from an older build, or a hand-edited one, must never become an invalid mode.
  it("lists exactly the modes the toggle offers", () => {
    expect(SEARCH_MODES).toEqual([SEARCH_MODE.release, SEARCH_MODE.track]);
    expect(SEARCH_MODE_OPTIONS.map((option) => option.value)).toEqual([...SEARCH_MODES]);
  });

  it("gives each mode a label and a hint, the hint saying what is matched", () => {
    for (const option of SEARCH_MODE_OPTIONS) {
      expect(option.label).not.toBe("");
      expect(option.hint).not.toBe("");
    }
    expect(SEARCH_MODE_OPTIONS.find((option) => option.value === "release")?.hint).toMatch(/folder/i);
    expect(SEARCH_MODE_OPTIONS.find((option) => option.value === "track")?.hint).toMatch(/file/i);
  });
});
