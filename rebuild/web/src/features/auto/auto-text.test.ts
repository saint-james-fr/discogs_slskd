import { describe, expect, it } from "vitest";

import type { AutoView } from "@/shared/ipc";

import { WEEKDAYS, clockTime, minutesOf, pausedText, stagesLine, stagesOff, windowLine } from "./auto-text";

const schedule = (overrides: Partial<AutoView["schedule"]> = {}) => ({
  startMinute: 60,
  endMinute: 480,
  days: [true, true, true, true, true, true, true],
  ...overrides,
});

const idleView: AutoView = {
  searchOn: false,
  transferOn: false,
  paused: "both_stages_off",
  schedule: { startMinute: 60, endMinute: 480, days: [true, true, true, true, true, true, true] },
  includeWantlist: false,
  hunts: 0,
  downloads: 0,
};

describe("auto page text", () => {
  it("says a same-day window in one line", () => {
    expect(windowLine(schedule())).toBe("Automation runs 01:00–08:00, every day.");
  });

  it("says a window that crosses midnight, since that changes which day it belongs to", () => {
    expect(windowLine(schedule({ startMinute: 23 * 60, endMinute: 7 * 60 }))).toBe(
      "Automation runs 23:00–07:00 next day, every day.",
    );
  });

  it("says a window ending at midnight as 24:00, not backwards", () => {
    expect(windowLine(schedule({ startMinute: 22 * 60, endMinute: 0 }))).toBe(
      "Automation runs 22:00–24:00, every day.",
    );
  });

  it("treats equal ends as the whole day", () => {
    expect(windowLine(schedule({ startMinute: 0, endMinute: 0 }))).toBe(
      "Automation runs all day, every day.",
    );
  });

  it("lists the weekdays that are on, Monday first", () => {
    expect(windowLine(schedule({ days: [false, true, false, true, false, false, false] }))).toBe(
      "Automation runs 01:00–08:00, Tue, Thu.",
    );
  });

  it("says so when no weekday is on", () => {
    const never: boolean[] = [false, false, false, false, false, false, false];
    expect(windowLine(schedule({ days: never }))).toBe("Automation never runs on its own.");
  });

  it("round-trips a time through the input format", () => {
    expect(clockTime(0)).toBe("00:00");
    expect(clockTime(23 * 60 + 59)).toBe("23:59");
    expect(minutesOf("08:30")).toBe(8 * 60 + 30);
    expect(WEEKDAYS).toHaveLength(7);
  });

  it("says what each pause means, as an action", () => {
    expect(pausedText.disk_full).toMatch(/disk space/i);
    expect(pausedText.volume_offline).toMatch(/folder/i);
    expect(pausedText.both_stages_off).toMatch(/Turn automation on/);
  });

  it("says which stages the master switch is running", () => {
    const view = (searchOn: boolean, transferOn: boolean) => ({ ...idleView, searchOn, transferOn }) as const;
    expect(stagesLine(view(true, true))).toMatch(/Hunting and downloading/);
    expect(stagesLine(view(true, false))).toMatch(/downloads stay manual/);
    expect(stagesLine(view(false, true))).toMatch(/hunts stay manual/);
    expect(stagesLine(view(false, false))).toMatch(/wait for you/);
  });

  it("knows when nothing is switched on", () => {
    const idle = {
      searchOn: false,
      transferOn: false,
      paused: "both_stages_off",
      schedule: schedule(),
      includeWantlist: false,
      hunts: 0,
      downloads: 0,
    } as const;
    expect(stagesOff({ ...idle })).toBe(true);
    expect(stagesOff({ ...idle, searchOn: true })).toBe(false);
  });
});
