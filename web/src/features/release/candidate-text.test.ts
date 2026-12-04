import { expect, it } from "vitest";

import type { ActiveTransferDto, TrackRow } from "@/shared/ipc";

import { trackDetail, trackState } from "./candidate-text";

const track = (overrides: Partial<TrackRow> = {}): TrackRow => ({
  position: "A1",
  title: "Green",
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

const requesting = (peer: string): ActiveTransferDto => ({
  position: "A1",
  peer,
  state: { kind: "requested" },
  bytesPerSecond: null,
  expectedSize: null,
});

it("names the transfer that is moving before an old retry state", () => {
  const exhausted = track({ retryAttempts: 7, nextRetryAt: null });

  expect(trackState(exhausted, "pick", [requesting("turkbro")])).toEqual({
    label: "Requesting",
    tone: "info",
  });

  const downloading: ActiveTransferDto = {
    position: "A1",
    peer: "rblammo",
    state: { kind: "in_progress", bytes: 1_000 },
    bytesPerSecond: 1_000,
    expectedSize: 30_000_000,
  };
  expect(trackState(exhausted, "pick", [downloading])).toEqual({
    label: "Downloading",
    tone: "accent",
  });
});

it("still says gave up when nothing is moving", () => {
  expect(trackState(track({ retryAttempts: 7, nextRetryAt: null }), "pick")).toEqual({
    label: "Gave up",
    tone: "bad",
  });
});

it("says the count and the wait in the row's detail line, not in the pill", () => {
  const now = 1_000;
  expect(trackDetail(track({ retryAttempts: 2, nextRetryAt: now + 60 * 60_000 }), [], now)).toBe(
    "Retry 2/5, next in 1 h",
  );
  expect(trackDetail(track({ retryAttempts: 7, nextRetryAt: null }), [], now)).toBe("Gave up after 7 tries");
  expect(trackDetail(track({ huntMisses: 1, nextSearchAt: now + 15 * 60_000 }), [], now)).toBe(
    "Searched 1×, next in 15 min",
  );
  // A moving transfer outranks the ladder, so the row says only what is happening.
  expect(
    trackDetail(track({ retryAttempts: 2, nextRetryAt: now + 60_000 }), [requesting("turkbro")], now),
  ).toBeUndefined();
  expect(trackDetail(track(), [], now)).toBeUndefined();
});

it("says what is available when a source exists and nothing is moving", () => {
  expect(trackState(track(), "pick")).toEqual({ label: "Not in library", tone: "neutral" });
  expect(trackState(track(), "below-floor")).toEqual({ label: "Below floor only", tone: "warn" });
  expect(trackState(track(), "no-source")).toEqual({ label: "No source", tone: "warn" });
});
