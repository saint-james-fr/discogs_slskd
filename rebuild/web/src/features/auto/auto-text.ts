import type { AutoView, PausedDto, ScheduleDto } from "@/shared/ipc";

/** The weekday names, Monday first, as the schedule editor shows them. */
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** Why automation is holding back, said as what to do about it. */
export const pausedText: Record<PausedDto, string> = {
  both_stages_off: "Both stages are off. Turn automation on to let the app start work on its own.",
  disk_full: "Free disk space is below the guard's floor. Downloads wait until there is room.",
  volume_offline: "A library folder cannot be read. Automation resumes when it is back.",
};

/** A time of day from minutes: "01:00". */
export const clockTime = (minutes: number) => {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
};

/** "Minutes from midnight" from a `<input type="time">` value, which is `HH:MM`. */
export const minutesOf = (value: string) => {
  const [hour = "0", minute = "0"] = value.split(":");
  const parsed = Number(hour) * 60 + Number(minute);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * The end of a window: 00:00 *is* the day's end, so it shows as "24:00" — otherwise a 22:00–00:00 window reads
 * backwards, and the whole day (00:00–00:00) reads as a zero-length one.
 */
const clockEnd = (minutes: number) => (minutes === 0 ? "24:00" : clockTime(minutes));

/**
 * The window said in one line. Equal ends mean the whole day, and an end before the start crosses midnight — the
 * two cases the schedule itself distinguishes.
 */
export const windowLine = (schedule: ScheduleDto) => {
  const days = WEEKDAYS.filter((_, index) => schedule.days[index] === true);
  const when = days.length === 0 ? "never" : days.length === 7 ? "every day" : days.join(", ");
  if (days.length === 0) {
    return "Automation never runs on its own.";
  }
  if (schedule.startMinute === schedule.endMinute) {
    return `Automation runs all day, ${when}.`;
  }
  // 00:00 is the day's end, not the next day's start: a 22:00–00:00 window ends tonight.
  const crosses = schedule.endMinute !== 0 && schedule.endMinute < schedule.startMinute;
  return `Automation runs ${clockTime(schedule.startMinute)}–${clockEnd(schedule.endMinute)}${crosses ? " next day" : ""}, ${when}.`;
};

/** Whether anything is switched on, which is what decides if the page shows "paused" at all. */
export const stagesOff = (view: AutoView) => !view.searchOn && !view.transferOn;

/** What the master switch says is running: the stages can be on separately, so name the partial states. */
export const stagesLine = (view: AutoView) => {
  if (view.searchOn && view.transferOn) {
    return "Hunting and downloading on their own.";
  }
  if (view.searchOn) {
    return "Hunting on its own; downloads stay manual.";
  }
  if (view.transferOn) {
    return "Downloading on its own; hunts stay manual.";
  }
  return "Hunt and download wait for you.";
};
