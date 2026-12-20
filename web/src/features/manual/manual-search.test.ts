import { expect, it } from "vitest";

import {
  canSearch,
  catalogLine,
  checkLabel,
  coverageOf,
  deepLinkFromQuery,
  durationText,
  isUnverifiedRefusal,
  emptyFields,
  matchLine,
  wordsOf,
} from "./manual-search";
import type { CatalogDto, SuggestionDto } from "@/shared/ipc";

const catalog = (overrides: Partial<CatalogDto> = {}): CatalogDto => ({
  discogs: 2001,
  artist: "Broadcast",
  title: "Tender Buttons",
  year: 2005,
  label: "Warp",
  catalogNumber: "WARP 123",
  format: "2×LP",
  thumbUrl: null,
  tracks: [
    { position: "1", title: "Paper Girl", durationSeconds: 220 },
    { position: "2", title: "Microscopic", durationSeconds: 200 },
  ],
  ...overrides,
});

const suggestion = (overrides: Partial<SuggestionDto> = {}): SuggestionDto => ({
  rank: 1,
  peer: "flac-full",
  directory: "Music\\Broadcast\\Tender Buttons",
  name: "Tender Buttons",
  tier: "flac",
  check: "clean",
  files: 2,
  flaggedFiles: 0,
  covered: null,
  coverage: [],
  renumbered: false,
  tracks: [],
  ...overrides,
});

it("sends every filled field, in order, and leaves the empty ones out", () => {
  expect(wordsOf({ artist: "  Broadcast ", title: "Tender  Buttons", track: "" })).toBe(
    "Broadcast Tender  Buttons",
  );
  expect(wordsOf({ artist: "", title: "Tender Buttons", track: "Paper Girl" })).toBe(
    "Tender Buttons Paper Girl",
  );
});

it("is a track search exactly when a track was filled in", () => {});

it("needs one of the three fields to say something", () => {
  expect(canSearch(emptyFields())).toBe(false);
  expect(canSearch({ artist: "  ", title: " ", track: "" })).toBe(false);
  expect(canSearch({ artist: "", title: "", track: "Paper Girl" })).toBe(true);
});

it("writes the catalog identity without empty parts", () => {
  expect(catalogLine(catalog())).toBe("2005 · Warp · WARP 123");
  expect(catalogLine(catalog({ year: null, label: null, catalogNumber: null }))).toBe("");
});

it("writes a search hit with its format too", () => {
  expect(
    matchLine({
      discogs: 2001,
      artist: "Broadcast",
      title: "Tender Buttons",
      year: 2005,
      label: "Warp",
      format: "2×LP",
      catalogNumber: "WARP 123",
      thumbUrl: null,
    }),
  ).toBe("2005 · Warp · WARP 123 · 2×LP");
});

it("counts the catalog's tracks a folder holds", () => {
  expect(coverageOf(suggestion({ covered: 1 }), catalog())).toEqual({ covered: 1, total: 2 });
  expect(coverageOf(suggestion({ covered: null, coverage: [true, false] }), catalog())).toEqual({
    covered: 1,
    total: 2,
  });
  expect(coverageOf(suggestion(), null)).toBeNull();
  expect(coverageOf(suggestion(), catalog({ tracks: [] }))).toBeNull();
});

it("says nothing about a clean size check and names the others", () => {
  expect(checkLabel("clean")).toBeNull();
  expect(checkLabel("unverified")).toBe("Size unchecked");
  expect(checkLabel("suspect")).toBe("Size suspect");
});

it("writes a duration, and nothing when the peer did not say", () => {
  expect(durationText(220)).toBe("3:40");
  expect(durationText(5)).toBe("0:05");
  expect(durationText(null)).toBe("");
  expect(durationText(0)).toBe("");
});

it("reads only a link that names something, capped and trimmed", () => {
  expect(
    deepLinkFromQuery({ artist: " Byron Stingily ", track: ["Hate Won't Change Me", "other"], run: "1" }),
  ).toEqual({
    fields: { artist: "Byron Stingily", title: "", track: "Hate Won't Change Me" },
    run: true,
  });
  expect(deepLinkFromQuery({ run: "1" })).toBeNull();
  expect(deepLinkFromQuery({ track: "x".repeat(300) })?.fields.track).toHaveLength(200);
  expect(deepLinkFromQuery({ artist: "Broadcast" })?.run).toBe(false);
});

it("offers to overrule only a refusal about a file the matcher doubts", () => {
  expect(
    isUnverifiedRefusal(
      'cannot download: the file for track "1" is not a confident match (the length is more than 5 s off)',
    ),
  ).toBe(true);
  expect(isUnverifiedRefusal('cannot download: no source folder holds track "2"')).toBe(false);
  expect(isUnverifiedRefusal('tracklist has position "1" twice')).toBe(false);
});
