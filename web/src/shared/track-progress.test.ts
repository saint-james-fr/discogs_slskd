import { expect, it } from "vitest";

import { row } from "@/app/testing";

import { trackBar } from "./track-progress";

it("paints the hunt's four buckets inside the album's tracks", () => {
  const bar = trackBar(
    row({
      status: "hunting",
      hunting: true,
      wanted: 10,
      filed: 3,
      progress: { filed: 3, found: 4, downloading: 2, remaining: 1, unwanted: 2 },
    }),
  );

  expect(bar.total).toBe(12);
  expect(bar.segments).toEqual([
    { tone: "filed", value: 3 },
    { tone: "found", value: 4 },
    { tone: "downloading", value: 2 },
    { tone: "remaining", value: 1 },
  ]);
  expect(bar.legend).toEqual([
    { tone: "filed", value: 3, label: "Filed" },
    { tone: "found", value: 4, label: "Found" },
    { tone: "downloading", value: 2, label: "Downloading" },
    { tone: "remaining", value: 1, label: "To find" },
    { tone: "unwanted", value: 2, label: "Not wanted" },
  ]);
  expect(bar.label).toBe(
    "3 tracks filed, 4 tracks found, 2 tracks downloading, 1 track to find, 2 tracks not wanted",
  );
});

it("a finished release is all filed with the unticked tracks only in the legend", () => {
  const bar = trackBar(
    row({
      status: "complete",
      wanted: 10,
      filed: 10,
      progress: { filed: 10, found: 0, downloading: 0, remaining: 0, unwanted: 2 },
    }),
  );

  expect(bar.total).toBe(12);
  expect(bar.segments).toEqual([{ tone: "filed", value: 10 }]);
  expect(bar.legend.map((item) => [item.tone, item.value])).toEqual([
    ["filed", 10],
    ["unwanted", 2],
  ]);
});

it("shows only what is on disk for a partly filed release nobody hunted", () => {
  const bar = trackBar(
    row({
      status: "not_hunted",
      wanted: 10,
      filed: 3,
      progress: { filed: 3, found: 0, downloading: 0, remaining: 7, unwanted: 0 },
    }),
  );

  expect(bar.segments).toEqual([{ tone: "filed", value: 3 }]);
  expect(bar.legend).toEqual([{ tone: "filed", value: 3, label: "Filed" }]);
  expect(bar.total).toBe(10);
});

it("stays empty and quiet for releases the app is not working on", () => {
  const skipped = row({
    status: "nothing_wanted",
    wanted: 0,
    progress: { filed: 0, found: 0, downloading: 0, remaining: 0, unwanted: 10 },
  });
  const neverHunted = row({
    status: "not_hunted",
    progress: { filed: 0, found: 0, downloading: 0, remaining: 3, unwanted: 0 },
  });
  const noTracks = row({
    status: "no_tracks",
    wanted: 0,
    progress: { filed: 0, found: 0, downloading: 0, remaining: 0, unwanted: 0 },
  });

  // Every empty rail hovers quiet; only the accessible label still says which empty it is.
  expect(trackBar(skipped)).toMatchObject({
    segments: [],
    legend: [],
    label: "Skipped",
  });
  expect(trackBar(neverHunted)).toMatchObject({
    segments: [],
    legend: [],
    label: "Never hunted",
  });
  expect(trackBar(noTracks)).toMatchObject({
    segments: [],
    legend: [],
    label: "No tracklist",
  });
});
