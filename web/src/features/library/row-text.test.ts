import { expect, it } from "vitest";

import { row } from "@/app/testing";

import { isAllGreen, rowMeta, rowState } from "./row-text";

it("calls a partly filed release Incomplete, not Never hunted", () => {
  expect(rowState(row({ status: "not_hunted", wanted: 10, filed: 3 }))).toEqual({
    headline: "Incomplete",
    tone: "warn",
  });
});

it("still calls a release with nothing on disk Never hunted", () => {
  expect(rowState(row({ status: "not_hunted", wanted: 10, filed: 0 }))).toEqual({
    headline: "Never hunted",
    tone: "neutral",
  });
});

it("keeps Skipped for a release the user skipped", () => {
  expect(rowState(row({ status: "nothing_wanted", wanted: 0, filed: 0 }))).toEqual({
    headline: "Skipped",
    tone: "neutral",
  });
});

it("says Incomplete while the remaining tracks are being searched", () => {
  expect(rowState(row({ status: "not_hunted", wanted: 10, filed: 3, search: "searching" }))).toEqual({
    headline: "Incomplete",
    detail: "Searching Soulseek…",
    tone: "warn",
  });
});

it("leaves the track counts to the bar instead of repeating them in the copy", () => {
  expect(rowState(row({ status: "hunting", hunting: true, wanted: 10, filed: 3 }))).toEqual({
    headline: "Hunting",
    tone: "info",
  });
  expect(rowState(row({ status: "transferring", wanted: 10, filed: 3 }))).toEqual({
    headline: "Downloading",
    tone: "accent",
  });
});

it("names the scope only, since the bar carries the counts", () => {
  expect(rowMeta(row({ scope: "collection" }))).toBe("");
  expect(rowMeta(row({ scope: "wantlist" }))).toBe("Wantlist");
  expect(rowMeta(row({ scope: "other" }))).toBe("Other");
});

it("calls a candidates row all green only when every missing track is found above the floor", () => {
  const found = row({
    status: "candidates_found",
    progress: { filed: 2, found: 5, downloading: 0, remaining: 0, unwanted: 1 },
  });
  expect(isAllGreen(found)).toBe(true);

  // One track still below the floor (or with no source) is orange, not all green.
  expect(isAllGreen({ ...found, progress: { ...found.progress, remaining: 1 } })).toBe(false);
  // A transfer is blue, not green.
  expect(isAllGreen({ ...found, progress: { ...found.progress, downloading: 1 } })).toBe(false);
  // A release nobody hunts, even fully found in old sources, is not an active all-green hunt.
  expect(isAllGreen({ ...found, status: "hunting" })).toBe(false);
});
