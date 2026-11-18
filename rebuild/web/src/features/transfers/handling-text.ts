import type { HandlingRow } from "@/shared/ipc";

/** How many automatic tries a track gets before it asks for a person (story 10.2). */
export const MAX_ATTEMPTS = 5;

/** "Attempt 2 of 5 · next try in 25 min": what Handling says about one failing track. */
export const handlingLine = (row: HandlingRow, now: number = Date.now()) =>
  `Attempt ${String(row.attempts)} of ${String(MAX_ATTEMPTS)} · ${
    row.nextTryAt === null ? "waiting for the user" : nextTryLine(row.nextTryAt, now)
  }`;

/** The wait, said the way a person plans around it. */
export const nextTryLine = (at: number, now: number = Date.now()) => {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 1) {
    return "next try now";
  }
  if (minutes < 60) {
    return `next try in ${String(minutes)} min`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return `next try in ${String(hours)} h`;
  }
  return `next try in ${String(Math.round(hours / 24))} days`;
};

/** What the section says when it is empty, which is the normal state. */
export const HANDLING_EMPTY = "Nothing is being retried. A failed download waits here between attempts.";
