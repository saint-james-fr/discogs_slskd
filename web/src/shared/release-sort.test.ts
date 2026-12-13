import { expect, it } from "vitest";

import { compareReleaseRows, parseSortParam, sortOptionsForFields, sortParam } from "./release-sort";

it("names artist and title sorts the way the library list does", () => {
  const labels = sortOptionsForFields(["artist", "title"]).map((option) => option.label);
  expect(labels).toContain("Artist (A–Z)");
  expect(labels).toContain("Artist (Z–A)");
  expect(labels).toContain("Title (A–Z)");
  expect(labels).toContain("Title (Z–A)");
});

it("names the last-finished sort by its two directions", () => {
  expect(sortOptionsForFields(["finished"]).map((option) => option.label)).toEqual([
    "Last download finished (oldest)",
    "Last download finished (newest)",
  ]);
});

it("orders by artist Z–A when asked", () => {
  const rows = [
    { artist: "Broadcast", title: "A" },
    { artist: "Aphex Twin", title: "B" },
  ];
  const sorted = [...rows].sort((left, right) => compareReleaseRows(left, right, "artist", "desc"));
  expect(sorted.map((row) => row.artist)).toEqual(["Broadcast", "Aphex Twin"]);
  expect(parseSortParam(sortParam("artist", "desc"))).toEqual({ sort: "artist", direction: "desc" });
});
