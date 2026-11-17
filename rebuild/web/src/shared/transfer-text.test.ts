import { expect, it, vi } from "vitest";

import { movesOnCountdown } from "./transfer-text";

it("counts down toward the server-stored move-on instant", () => {
  vi.setSystemTime(new Date(1_700_000_000_000));
  expect(movesOnCountdown(1_700_000_125_000)).toBe("moves on in 2:05");
  vi.useRealTimers();
});
