import { afterEach, describe, expect, it, vi } from "vitest";

import { createRedisGuard, REDIS_GUARD_RETRY_MS } from "../src/downloads/redis-guard.ts";

describe("createRedisGuard", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips Redis while in cooldown after a failure", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let calls = 0;
    const guard = createRedisGuard("test", () => {});
    const failing = (): Promise<string[]> =>
      new Promise((_, reject) => {
        calls += 1;
        reject(new Error("Command timed out"));
      });

    expect(await guard([], failing)).toEqual([]);
    expect(calls).toBe(1);

    vi.setSystemTime(REDIS_GUARD_RETRY_MS - 1);
    const peerFallback: string[] = ["peer"];
    expect(await guard(peerFallback, failing)).toEqual(peerFallback);
    expect(calls).toBe(1);

    vi.setSystemTime(REDIS_GUARD_RETRY_MS);
    expect(await guard([], failing)).toEqual([]);
    expect(calls).toBe(2);
  });
});
