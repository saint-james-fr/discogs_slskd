import { expect, it } from "vitest";

import { candidate, sourceFile as file } from "./release-page-fixtures";
import { libraryCounts, missingWithSources, sourcesTeaser } from "./library-metrics";

it("counts filed wanted tracks for the library tile", () => {
  expect(
    libraryCounts([
      { wanted: true, filed: true },
      { wanted: true, filed: false },
      { wanted: false, filed: false },
    ] as never),
  ).toEqual({ filed: 1, wanted: 2 });
});

it("says when missing tracks have no source yet", () => {
  const tracks = [
    { wanted: true, filed: false, position: "A2" },
    { wanted: true, filed: false, position: "B1" },
  ] as never;
  expect(missingWithSources(tracks, [])).toBe("2 missing tracks have no source yet");
});

it("describes how many missing tracks have a source", () => {
  const tracks = [
    { wanted: true, filed: true, position: "A1" },
    { wanted: true, filed: false, position: "A2" },
    { wanted: true, filed: false, position: "B1" },
  ] as never;
  const candidates = [candidate({ tracks: [null, file(), null] })];
  expect(missingWithSources(tracks, candidates)).toBe("1 of 2 missing have sources");
});

it("teases top peers on the Sources tile", () => {
  expect(sourcesTeaser([candidate({ peer: "a" }), candidate({ peer: "b" }), candidate({ peer: "c" })])).toBe(
    "a · b +1",
  );
});
