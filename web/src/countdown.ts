import type { MovesOn } from "../../src/downloads/moves-on.ts";

// m:ss for a span of milliseconds. Rounds up, so the last second still shows.
export const formatRemaining = (remainingMs: number): string => {
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(totalSeconds % 60).padStart(2, "0")}`;
};

// The text under a queued file or release: when it moves on and what happens then. The server sends only the
// deadline; the browser counts down from it. At zero the server has not yet acted, so the text says it is checking.
export const movesOnText = (movesOn: MovesOn, nowMs: number): string => {
  if (movesOn.kind === "paused" || movesOn.at === null) return "Paused while Redis is down";
  const remainingMs = Date.parse(movesOn.at) - nowMs;
  if (remainingMs <= 0) return "Checking for another peer…";
  const when = formatRemaining(remainingMs);
  return movesOn.kind === "hedge" ? `tries another peer in ${when}` : `gives up in ${when}`;
};
