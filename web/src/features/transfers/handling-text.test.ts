import { describe, expect, it } from "vitest";

import type { HandlingRow } from "@/shared/ipc";

import { HANDLING_EMPTY, MAX_ATTEMPTS, handlingLine, nextTryLine } from "./handling-text";

const row = (overrides: Partial<HandlingRow> = {}): HandlingRow => ({
  release: 1,
  artist: "Broadcast",
  title: "Tender Buttons",
  thumbUrl: null,
  track: "A2",
  attempts: 2,
  nextTryAt: 0,
  ...overrides,
});

describe("handling text", () => {
  it("says which attempt and when the next one is", () => {
    const now = 1_000_000;
    expect(handlingLine(row({ nextTryAt: now + 25 * 60_000 }), now)).toBe(
      `Attempt 2 of ${String(MAX_ATTEMPTS)} · next try in 25 min`,
    );
  });

  it("counts in hours and days once the wait is long", () => {
    const now = 0;
    expect(nextTryLine(3 * 60 * 60_000, now)).toBe("next try in 3 h");
    expect(nextTryLine(50 * 60 * 60_000, now)).toBe("next try in 2 days");
    expect(nextTryLine(-1, now)).toBe("next try now");
  });

  it("says a track with no wait left is waiting for the user", () => {
    expect(handlingLine(row({ nextTryAt: null }))).toContain("waiting for the user");
  });

  it("says the empty case is normal", () => {
    expect(HANDLING_EMPTY).toMatch(/Nothing is being retried/);
  });
});
