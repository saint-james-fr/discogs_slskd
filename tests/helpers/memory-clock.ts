import type { ClockStore } from "../../src/downloads/clock-store.ts";

// In-memory stand-in for the Redis offline clock, for the download flows. The real store is tested against Redis in
// tests/clock-store.test.ts. Here time moves only when a test calls advance(), and down=true makes it fail open as the
// real store does during a Redis outage.
export type MemoryClock = ClockStore & {
  advance: (ms: number) => void;
  down: boolean;
};

export const createMemoryClock = (): MemoryClock => {
  const remaining = new Map<string, number>();

  const clock: MemoryClock = {
    down: false,
    advance: (ms) => {
      for (const [username, left] of remaining) {
        const next = left - ms;
        if (next > 0) remaining.set(username, next);
        else remaining.delete(username);
      }
    },
    skipPeer: async (username, windowMs) => {
      if (!clock.down) remaining.set(username, windowMs);
    },
    clearSkips: async (usernames) => {
      if (clock.down) return;
      for (const username of usernames) remaining.delete(username);
    },
    clearAllSkips: async () => {
      if (clock.down) return null;
      const count = remaining.size;
      remaining.clear();
      return count;
    },
    remainingSkipMs: async (username) => (clock.down ? 0 : (remaining.get(username) ?? 0)),
    isSkipped: async (username) => (clock.down ? false : (remaining.get(username) ?? 0) > 0),
    skippedUsernames: async () => (clock.down ? [] : [...remaining.keys()]),
    tick: async () => undefined,
  };
  return clock;
};
