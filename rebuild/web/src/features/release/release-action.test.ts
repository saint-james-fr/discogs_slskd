import { expect, it } from "vitest";

import type { ReleaseView } from "@/shared/ipc";

import { primaryAction } from "./release-action";

const view = (overrides: {
  status?: ReleaseView["release"]["status"];
  hunting?: boolean;
  missing?: number;
  picks?: number;
  belowFloor?: number;
  transfers?: number;
}): ReleaseView => {
  const missing = overrides.missing ?? 1;
  return {
    release: { hunting: overrides.hunting ?? false, status: overrides.status ?? "candidates_found" },
    tracks: Array.from({ length: missing }, (_, index) => ({
      position: String(index + 1),
      title: `Track ${String(index + 1)}`,
      durationSeconds: null,
      wanted: true,
      filed: false,
      huntMisses: null,
      nextSearchAt: null,
      retryAttempts: null,
      nextRetryAt: null,
    })),
    plan: {
      picks: Array.from({ length: overrides.picks ?? 0 }, (_, index) => ({
        position: String(index + 1),
        peer: "keeper",
        directory: "Music\\Album",
        remotePath: `Music\\Album\\${String(index + 1)}.flac`,
        file: {
          path: `Music\\Album\\${String(index + 1)}.flac`,
          size: 1,
          extension: "flac",
          bitRate: null,
          bitDepth: 16,
          sampleRate: 44_100,
          lengthSecs: 200,
        },
        verified: true,
      })),
      leftOut: Array.from({ length: overrides.belowFloor ?? 0 }, (_, index) => ({
        position: `below-${String(index + 1)}`,
        why: "below_floor" as const,
      })),
      totalBytes: 0,
    },
    activeTransfers: Array.from({ length: overrides.transfers ?? 0 }, (_, index) => ({
      position: String(index + 1),
      peer: "keeper",
      state: { kind: "requested" as const },
      bytesPerSecond: null,
    })),
  } as ReleaseView;
};

it("downloads the plan when it has picks", () => {
  expect(primaryAction(view({ picks: 3 }))).toEqual({ kind: "download", label: "Download 3" });
});

it("has no primary hunt when missing tracks still need background search", () => {
  expect(primaryAction(view({ status: "not_hunted" }))).toEqual({ kind: "none", label: "" });
  expect(primaryAction(view({ hunting: true }))).toEqual({ kind: "none", label: "" });
  expect(primaryAction(view({ hunting: true, picks: 2 }))).toEqual({
    kind: "download",
    label: "Download 2",
  });
});

it("takes a below-floor copy only when nothing better exists", () => {
  expect(primaryAction(view({ belowFloor: 3 }))).toEqual({ kind: "take-anyway", label: "Take anyway" });
});

it("cancels a transfer when there is nothing new to download", () => {
  expect(primaryAction(view({ status: "transferring", transfers: 1 }))).toEqual({
    kind: "cancel",
    label: "Cancel downloads",
  });
});

it("unskips a release the user skipped", () => {
  expect(primaryAction(view({ status: "nothing_wanted" }))).toEqual({
    kind: "unskip",
    label: "Unskip & hunt",
  });
});

it("has no primary action for a complete release", () => {
  expect(primaryAction(view({ status: "complete", missing: 0 }))).toEqual({ kind: "none", label: "" });
});

it("prefers download over cancel when picks exist during a transfer", () => {
  expect(primaryAction(view({ transfers: 1, picks: 2 }))).toEqual({
    kind: "download",
    label: "Download 2",
  });
});
