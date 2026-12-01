import { expect, it } from "vitest";

import { row } from "@/app/testing";

import { rowState } from "./row-text";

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
