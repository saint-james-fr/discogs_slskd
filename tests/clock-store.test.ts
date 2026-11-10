import { once } from "node:events";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createClockStore, MAX_TICK_STEP_MS, SKIP_TICK_MS } from "../src/downloads/clock-store.ts";
import { REDIS_GUARD_RETRY_MS } from "../src/downloads/redis-guard.ts";
import { connectTestRedis } from "./helpers/redis-test.ts";
import { createRedis } from "../src/live/stream.ts";

// Real Redis, database 12. No other suite uses it, so flushing it is safe.
const TEST_REDIS_URL = process.env["REDIS_TEST_CLOCK_URL"] ?? "redis://localhost:6380/12";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("offline peer clock store", () => {
  const redis = createRedis(TEST_REDIS_URL);
  let clock = 0;
  let logs: string[] = [];

  const storeAt = (startedAt: number) =>
    createClockStore({ redis, now: () => clock, startedAt, log: (message) => logs.push(message) });

  // Redis is "down" for the store once the client has closed its socket. Commands then fail at once.
  const stopRedis = async () => {
    const ended = once(redis, "end");
    redis.disconnect();
    await ended;
  };

  beforeAll(async () => {
    await connectTestRedis(redis);
  });

  beforeEach(async () => {
    clock = 0;
    logs = [];
    await connectTestRedis(redis);
    await redis.flushdb();
  });

  afterAll(() => {
    redis.disconnect();
  });

  it("skips a peer until its window has accrued, one tick at a time", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", MINUTE_MS);
    expect(await store.isSkipped("ghost")).toBe(true);

    // 11 ticks of 5 s give 55 s: still inside the minute.
    for (let i = 0; i < 11; i += 1) {
      clock += SKIP_TICK_MS;
      await store.tick();
    }
    expect(await store.isSkipped("ghost")).toBe(true);

    clock += SKIP_TICK_MS;
    await store.tick();
    expect(await store.isSkipped("ghost")).toBe(false);
  });

  it("counts at most 10 seconds for a long gap inside a running process", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", 30 * MINUTE_MS);

    clock += 2 * HOUR_MS;
    await store.tick();

    expect(await redis.hget("peer-skip:ghost", "accruedMs")).toBe(String(MAX_TICK_STEP_MS));
    expect(await store.isSkipped("ghost")).toBe(true);
  });

  it("keeps accrued time across a restart and counts nothing for the time the app was down", async () => {
    const first = storeAt(0);
    await first.skipPeer("ghost", HOUR_MS);
    for (let i = 0; i < 6; i += 1) {
      clock += SKIP_TICK_MS;
      await first.tick();
    }
    expect(await redis.hget("peer-skip:ghost", "accruedMs")).toBe("30000");

    // The app stops for two hours. Its next process starts counting from its own start.
    clock += 2 * HOUR_MS;
    const second = storeAt(clock);
    clock += SKIP_TICK_MS;
    await second.tick();

    expect(await redis.hget("peer-skip:ghost", "accruedMs")).toBe("35000");
    expect(await second.isSkipped("ghost")).toBe(true);
  });

  it("pauses during a Redis outage and resumes where it stopped", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", HOUR_MS);
    clock += SKIP_TICK_MS;
    await store.tick();
    expect(await redis.hget("peer-skip:ghost", "accruedMs")).toBe("5000");

    await stopRedis();
    clock += 10 * MINUTE_MS;
    await expect(store.tick()).resolves.toBeUndefined();

    await connectTestRedis(redis);
    await sleep(REDIS_GUARD_RETRY_MS + 50);
    clock += SKIP_TICK_MS;
    await store.tick();
    // The outage added nothing: only the 5 s since the last tick counts.
    expect(await redis.hget("peer-skip:ghost", "accruedMs")).toBe("10000");
  });

  it("fails open while Redis is stopped: nothing throws, the peer is not skipped, and one line is logged", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", HOUR_MS);

    await stopRedis();
    expect(await store.isSkipped("ghost")).toBe(false);
    expect(await store.isSkipped("ghost")).toBe(false);
    await expect(store.skipPeer("other", HOUR_MS)).resolves.toBeUndefined();
    expect(logs).toHaveLength(1);

    await connectTestRedis(redis);
    await sleep(REDIS_GUARD_RETRY_MS + 50);
    expect(await store.isSkipped("ghost")).toBe(true);
  });

  it("clears one skip for a peer that answered, and clears every skip at once", async () => {
    const store = storeAt(0);
    await store.skipPeer("alpha", HOUR_MS);
    await store.skipPeer("beta", HOUR_MS);
    await store.skipPeer("gamma", HOUR_MS);

    await store.clearSkips(["alpha"]);
    expect(await store.isSkipped("alpha")).toBe(false);
    expect(await store.isSkipped("beta")).toBe(true);

    expect(await store.clearAllSkips()).toBe(2);
    expect(await store.isSkipped("beta")).toBe(false);
    expect(await store.isSkipped("gamma")).toBe(false);
    expect(await store.clearAllSkips()).toBe(0);
  });

  it("reports the time left on a skip, which is 0 for a peer that is not skipped", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", HOUR_MS);
    for (let i = 0; i < 20; i += 1) {
      clock += SKIP_TICK_MS;
      await store.tick();
    }

    expect(await store.remainingSkipMs("ghost")).toBe(HOUR_MS - 100_000);
    expect(await store.remainingSkipMs("nobody")).toBe(0);
  });
});
