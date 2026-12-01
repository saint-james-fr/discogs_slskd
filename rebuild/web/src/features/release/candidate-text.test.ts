import { expect, it } from "vitest";

import type { ActiveTransferDto, TrackRow } from "@/shared/ipc";

import { trackState } from "./candidate-text";

const track = (overrides: Partial<TrackRow> = {}): TrackRow => ({
  position: "A1",
  title: "Green",
  durationSeconds: null,
  wanted: true,
  filed: false,
  huntMisses: null,
  nextSearchAt: null,
  retryAttempts: null,
  nextRetryAt: null,
  ...overrides,
});

const requesting = (peer: string): ActiveTransferDto => ({
  position: "A1",
  peer,
  state: { kind: "requested" },
  bytesPerSecond: null,
});

it("names the transfer that is moving before an old retry state", () => {
  const exhausted = track({ retryAttempts: 7, nextRetryAt: null });

  expect(trackState(exhausted, "pick", [requesting("turkbro")])).toEqual({
    label: "Requesting from turkbro",
    tone: "info",
  });

  const downloading: ActiveTransferDto = {
    position: "A1",
    peer: "rblammo",
    state: { kind: "in_progress", bytes: 1_000 },
    bytesPerSecond: 1_000,
  };
  expect(trackState(exhausted, "pick", [downloading])).toEqual({
    label: "Downloading from rblammo",
    tone: "accent",
  });
});

it("still says gave up when nothing is moving", () => {
  expect(trackState(track({ retryAttempts: 7, nextRetryAt: null }), "pick")).toEqual({
    label: "Gave up after 7 tries",
    tone: "bad",
  });
});

it("says what is available when a source exists and nothing is moving", () => {
  expect(trackState(track(), "pick")).toEqual({ label: "Not in library", tone: "neutral" });
  expect(trackState(track(), "below-floor")).toEqual({ label: "Below floor only", tone: "warn" });
  expect(trackState(track(), "no-source")).toEqual({ label: "No source", tone: "warn" });
});
