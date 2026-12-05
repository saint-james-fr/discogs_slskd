import { expect, it } from "vitest";

import type { CandidateDto, ReleaseView, TrackRow } from "@/shared/ipc";

import { belowFloorPicks } from "./take-anyway";

const track = (position: string, overrides: Partial<TrackRow> = {}): TrackRow => ({
  position,
  title: `Track ${position}`,
  durationSeconds: null,
  wanted: true,
  filed: false,
  filedPath: null,
  huntMisses: null,
  nextSearchAt: null,
  retryAttempts: null,
  nextRetryAt: null,
  planAvailability: null,
  ...overrides,
});

const file = (peer: string, position: string) => ({
  path: `Music\\${peer}\\${position}.flac`,
  size: 1,
  extension: "flac",
  bitRate: null,
  bitDepth: 16,
  sampleRate: 44_100,
  lengthSecs: 200,
});

const candidate = (peer: string, holds: readonly string[]): CandidateDto => {
  const tracks = ["1", "2", "3"].map((position) => (holds.includes(position) ? file(peer, position) : null));
  return {
    peer,
    directory: `Music\\${peer}`,
    foundBy: { kind: "release_search" },
    tier: "flac",
    check: "clean",
    flaggedFiles: 0,
    files: holds.length,
    covers: tracks.map((each) => each !== null),
    tracks,
    extras: 0,
    verified: tracks.map((each) => each !== null),
    belowFloor: true,
    partial: false,
    freeSlot: true,
    uploadSpeed: 1,
    queueLength: 0,
    queueBurns: 0,
  };
};

const view = (overrides: Partial<ReleaseView> = {}): ReleaseView =>
  ({
    tracks: [track("1"), track("2"), track("3")],
    candidates: [candidate("first", ["1", "2"]), candidate("second", ["2", "3"])],
    plan: {
      picks: [],
      leftOut: [
        { position: "1", why: "below_floor" },
        { position: "2", why: "below_floor" },
        { position: "3", why: "below_floor" },
      ],
      totalBytes: 0,
    },
    ...overrides,
  }) as ReleaseView;

it("takes the best-ranked source that holds each below-floor track", () => {
  expect(belowFloorPicks(view())).toEqual([
    { position: "1", peer: "first", remotePath: "Music\\first\\1.flac" },
    { position: "2", peer: "first", remotePath: "Music\\first\\2.flac" },
    { position: "3", peer: "second", remotePath: "Music\\second\\3.flac" },
  ]);
});

it("can take one track, and skips filed or unwanted ones", () => {
  expect(belowFloorPicks(view(), ["3"])).toEqual([
    { position: "3", peer: "second", remotePath: "Music\\second\\3.flac" },
  ]);
  const filed = view({ tracks: [track("1", { filed: true }), track("2"), track("3", { wanted: false })] });
  expect(belowFloorPicks(filed)).toEqual([
    { position: "2", peer: "first", remotePath: "Music\\first\\2.flac" },
  ]);
});
