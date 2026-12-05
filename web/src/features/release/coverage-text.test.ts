import { expect, it } from "vitest";

import type { CandidateDto, PlanDto, TrackRow } from "@/shared/ipc";

import { coverageSummary } from "./coverage-text";

const track = (position: string, wanted = true): TrackRow => ({
  position,
  title: `Track ${position}`,
  durationSeconds: null,
  wanted,
  filed: false,
  filedPath: null,
  huntMisses: null,
  nextSearchAt: null,
  retryAttempts: null,
  nextRetryAt: null,
  planAvailability: null,
});

const candidate = (
  peer: string,
  directory: string,
  holds: readonly number[],
  overrides: Partial<CandidateDto> = {},
): CandidateDto => ({
  peer,
  directory,
  foundBy: { kind: "release_search" },
  tier: "flac",
  check: "clean",
  flaggedFiles: 0,
  files: holds.length,
  covers: [0, 1, 2].map((index) => holds.includes(index)),
  tracks: [0, 1, 2].map((index) =>
    holds.includes(index)
      ? {
          path: `${directory}\\${String(index + 1)}.flac`,
          size: 1,
          extension: "flac",
          bitRate: null,
          bitDepth: 16,
          sampleRate: 44_100,
          lengthSecs: 200,
        }
      : null,
  ),
  extras: 0,
  verified: [0, 1, 2].map((index) => holds.includes(index)),
  belowFloor: false,
  partial: false,
  freeSlot: true,
  uploadSpeed: 1,
  queueLength: 0,
  queueBurns: 0,
  ...overrides,
});

const plan = (peers: readonly string[], belowFloor = 0): PlanDto => ({
  picks: peers.map((peer, index) => ({
    position: String(index + 1),
    peer,
    directory: `Music\\${peer}`,
    remotePath: `Music\\${peer}\\${String(index + 1)}.flac`,
    file: {
      path: `Music\\${peer}\\${String(index + 1)}.flac`,
      size: 1,
      extension: "flac",
      bitRate: null,
      bitDepth: 16,
      sampleRate: 44_100,
      lengthSecs: 200,
    },
    verified: true,
  })),
  leftOut: Array.from({ length: belowFloor }, (_, index) => ({
    position: `x-${String(index)}`,
    why: "below_floor" as const,
  })),
  totalBytes: 0,
});

const tracks = [track("1"), track("2"), track("3")];
const hunting = { hunting: false };

it("says when nothing has been found", () => {
  expect(coverageSummary({ release: hunting, tracks, candidates: [], plan: plan([]) })).toEqual({
    line: "No sources yet",
    tone: "neutral",
    covered: 0,
    total: 3,
    missing: ["1", "2", "3"],
  });
});

it("names the one source and its quality", () => {
  const keeper = candidate("keeper", "Music\\keeper", [0, 1, 2]);
  expect(
    coverageSummary({
      release: hunting,
      tracks,
      candidates: [keeper],
      plan: plan(["keeper", "keeper", "keeper"]),
    }),
  ).toEqual({
    line: "1 source · keeper · FLAC 16/44",
    tone: "neutral",
    covered: 3,
    total: 3,
    missing: [],
  });
});

it("reads the mix when the plan spans peers", () => {
  const flac = candidate("vinyl-keeper", "Music\\vinyl-keeper", [0, 1]);
  const mp3 = candidate("mp3-sharer", "Music\\mp3-sharer", [0, 1, 2], { tier: "mp3_320" });
  const picks = plan(["vinyl-keeper", "vinyl-keeper", "mp3-sharer"]);
  // The third pick takes the 320 file, so the sentence reads it as a 320 — not as the folder it came from.
  picks.picks = picks.picks.map((pick, index) =>
    index === 2 ? { ...pick, file: { ...pick.file, extension: "mp3", bitRate: 320, bitDepth: null } } : pick,
  );
  expect(
    coverageSummary({
      release: hunting,
      tracks,
      candidates: [mp3, flac],
      plan: picks,
    }),
  ).toEqual({
    line: "2 sources · 2 from vinyl-keeper (FLAC 16/44), 1 from mp3-sharer (MP3 320)",
    tone: "neutral",
    covered: 3,
    total: 3,
    missing: [],
  });
});

it("counts a wanted track no source holds and warns", () => {
  const keeper = candidate("keeper", "Music\\keeper", [0, 1]);
  expect(
    coverageSummary({ release: hunting, tracks, candidates: [keeper], plan: plan(["keeper", "keeper"]) }),
  ).toEqual({ line: "1 source · 3 has no source", tone: "warn", covered: 2, total: 3, missing: ["3"] });
});

it("says when every source is below the floor", () => {
  const keeper = candidate("keeper", "Music\\keeper", [0, 1, 2], { belowFloor: true });
  expect(coverageSummary({ release: hunting, tracks, candidates: [keeper], plan: plan([], 3) })).toEqual({
    line: "No source above your floor",
    tone: "warn",
    covered: 3,
    total: 3,
    missing: [],
  });
});

it("ignores unticked tracks and says a hunt is on", () => {
  const keeper = candidate("keeper", "Music\\keeper", [0, 1, 2]);
  expect(
    coverageSummary({
      release: { hunting: true },
      tracks: [track("1"), track("2", false), track("3")],
      candidates: [keeper],
      plan: plan(["keeper", "keeper"]),
    }),
  ).toEqual({
    line: "1 source · keeper · FLAC 16/44",
    tone: "neutral",
    covered: 2,
    total: 2,
    missing: [],
  });
});

it("reads a pick at its own file's tier, not the folder's", () => {
  const wavFolder = candidate("keeper", "Music\\keeper", [0, 1, 2], { tier: "wav" });
  const aiff = {
    ...plan(["keeper", "keeper", "keeper"]),
    picks: plan(["keeper", "keeper", "keeper"]).picks.map((pick) => ({
      ...pick,
      file: { ...pick.file, extension: "aiff" },
    })),
  };
  const summary = coverageSummary({ release: hunting, tracks, candidates: [wavFolder], plan: aiff });
  expect(summary.line).toBe("1 source · keeper · AIFF 16/44");
});
