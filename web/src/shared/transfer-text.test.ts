import { expect, it, vi } from "vitest";

import type { ActiveTransferDto } from "./ipc";

import { movesOnCountdown, transferLine } from "./transfer-text";

it("counts down toward the server-stored move-on instant", () => {
  vi.setSystemTime(new Date(1_700_000_000_000));
  expect(movesOnCountdown(1_700_000_125_000)).toBe("moves on in 2:05");
  vi.useRealTimers();
});

it("shows a speed while bytes move, and nothing when there is no rate yet", () => {
  const moving: ActiveTransferDto = {
    position: "1",
    peer: "flac-a",
    state: { kind: "in_progress", bytes: 1_000_000 },
    bytesPerSecond: 2_400_000,
  };
  expect(transferLine(moving)).toContain("2.4 MB/s");

  // A rate under a megabyte reads in kilobytes, which is a number a person can judge.
  expect(transferLine({ ...moving, bytesPerSecond: 850_000 })).toContain("850 kB/s");

  // No rate yet, or a stall: the line says what the transfer is doing and does not invent a speed.
  for (const bytesPerSecond of [null, 0]) {
    expect(transferLine({ ...moving, bytesPerSecond })).not.toContain("/s");
  }
});
