import { describe, expect, it } from "vitest";

import {
  defaultSortForHuntQueue,
  defaultSortForNeedsYou,
  defaultSortForTransfers,
  sortOptionsForNeedsYou,
} from "../web/src/list-sort.ts";

describe("list-sort defaults", () => {
  it("picks activity-first defaults for hunt and failed lanes", () => {
    expect(defaultSortForHuntQueue()).toBe("searched");
    expect(defaultSortForTransfers()).toBe("updated");
    expect(defaultSortForNeedsYou("search_failed")).toBe("searched");
    expect(defaultSortForNeedsYou("download_gave_up")).toBe("updated");
  });

  it("offers sort on every Needs-you lane", () => {
    const lanes = [
      "library",
      "contested",
      "below_floor",
      "incomplete_album",
      "search_failed",
      "download_gave_up",
      "handling",
      "searched_no_match",
    ] as const;
    for (const lane of lanes) {
      expect(sortOptionsForNeedsYou(lane).length).toBeGreaterThanOrEqual(3);
      expect(sortOptionsForNeedsYou(lane).some((option) => option.value === defaultSortForNeedsYou(lane))).toBe(true);
    }
  });
});
