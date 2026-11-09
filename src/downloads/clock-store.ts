import type { Redis } from "ioredis";

import { assertAllOk, createRedisGuard } from "./redis-guard.ts";

// Offline skips for peers. Each skipped peer has a hash with the time it has accrued and the window it must reach.
// Ticks add the time, so the clock runs only while this process runs. A tick that cannot reach Redis adds nothing,
// so the clock pauses during an outage (KTD1).

export const SKIP_TICK_MS = 5_000;
// A tick counts at most this much time. A longer gap inside a running process (a laptop sleep) is not offline time.
export const MAX_TICK_STEP_MS = 10_000;

const SKIP_SET = "peer-skips";
const skipKey = (username: string): string => `peer-skip:${username}`;

export type ClockStoreDeps = {
  redis: Redis;
  now: () => number;
  // The first tick counts from here, so time before this process started is never counted (R2).
  startedAt: number;
  log?: (message: string) => void;
};

// Every method resolves even when Redis fails. Reads fail open (not skipped), and writes are logged and dropped.
export type ClockStore = {
  skipPeer: (username: string, windowMs: number) => Promise<void>;
  clearSkips: (usernames: string[]) => Promise<void>;
  // Returns how many skips were cleared, or null when Redis could not be reached (nothing was cleared).
  clearAllSkips: () => Promise<number | null>;
  // Time left on a peer's skip, 0 when it is not skipped.
  remainingSkipMs: (username: string) => Promise<number>;
  isSkipped: (username: string) => Promise<boolean>;
  // Every peer skipped right now, in one read. A Redis failure yields an empty list, so callers fall open and treat
  // nobody as skipped (R17), exactly as remainingSkipMs does.
  skippedUsernames: () => Promise<string[]>;
  tick: () => Promise<void>;
};

export const createClockStore = (deps: ClockStoreDeps): ClockStore => {
  const { redis, now } = deps;
  const log = deps.log ?? ((message: string) => console.warn(message));
  let lastTickAt = deps.startedAt;
  const attempt = createRedisGuard("Offline peer clock", log);

  const removeSkip = (username: string) => redis.multi().del(skipKey(username)).srem(SKIP_SET, username);

  const remainingSkipMs = (username: string): Promise<number> =>
    attempt(0, async () => {
      const [accrued, windowMs] = await redis.hmget(skipKey(username), "accruedMs", "windowMs");
      if (accrued === null || windowMs === null) return 0;
      return Math.max(0, Number(windowMs) - Number(accrued));
    });

  return {
    skipPeer: (username, windowMs) =>
      attempt(undefined, async () => {
        assertAllOk(
          await redis
            .multi()
            .hset(skipKey(username), { accruedMs: 0, windowMs })
            .sadd(SKIP_SET, username)
            .exec(),
        );
      }),

    clearSkips: (usernames) =>
      attempt(undefined, async () => {
        if (usernames.length === 0) return;
        const multi = redis.multi();
        for (const username of usernames) multi.del(skipKey(username));
        multi.srem(SKIP_SET, ...usernames);
        assertAllOk(await multi.exec());
      }),

    clearAllSkips: () =>
      attempt<number | null>(null, async () => {
        const peers = await redis.smembers(SKIP_SET);
        if (peers.length === 0) return 0;
        const multi = redis.multi();
        for (const username of peers) multi.del(skipKey(username));
        multi.srem(SKIP_SET, ...peers);
        assertAllOk(await multi.exec());
        return peers.length;
      }),

    remainingSkipMs,
    isSkipped: async (username) => (await remainingSkipMs(username)) > 0,
    skippedUsernames: () => attempt<string[]>([], async () => redis.smembers(SKIP_SET)),

    tick: async () => {
      const current = now();
      const stepMs = Math.min(Math.max(current - lastTickAt, 0), MAX_TICK_STEP_MS);
      // Moves on even when the write fails, so an outage is never counted later.
      lastTickAt = current;
      await attempt(undefined, async () => {
        for (const username of await redis.smembers(SKIP_SET)) {
          const accrued = await redis.hincrby(skipKey(username), "accruedMs", stepMs);
          const windowMs = await redis.hget(skipKey(username), "windowMs");
          // A skip cleared since the set was read leaves an accrued field with no window. Remove it too.
          if (windowMs === null || accrued >= Number(windowMs)) {
            assertAllOk(await removeSkip(username).exec());
          }
        }
      });
    },
  };
};

// Runs the tick on an interval. Returns the function that stops it.
export const startClockTicks = (store: ClockStore, intervalMs = SKIP_TICK_MS): (() => void) => {
  const timer = setInterval(() => void store.tick(), intervalMs);
  return () => clearInterval(timer);
};
