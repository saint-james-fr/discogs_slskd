import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { emitChange, setChangePublisher, type LiveChange } from "../src/live/events.ts";
import { createRedis, createStreamPublisher, STREAM_KEY } from "../src/live/stream.ts";
import { connectTestRedis } from "./helpers/redis-test.ts";

// Real Redis, database 14. live-socket.test.ts uses 15, and the two files run in parallel, so they must not share a stream.
const TEST_REDIS_URL = process.env["REDIS_TEST_EVENTS_URL"] ?? "redis://localhost:6380/14";

const flushMicrotasks = async (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe("emitChange", () => {
  it("hands the change to the installed publisher", async () => {
    const published: LiveChange[] = [];
    setChangePublisher(async (change) => {
      published.push(change);
    });

    emitChange({ kind: "release", releaseId: 7 });
    await flushMicrotasks();

    expect(published).toEqual([{ kind: "release", releaseId: 7 }]);
  });

  it("never throws, even when publishing fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    setChangePublisher(async () => {
      throw new Error("Redis is down");
    });

    expect(() => emitChange({ kind: "batch", batchId: "b1" })).not.toThrow();
    await flushMicrotasks();

    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("stream publisher", () => {
  const redis = createRedis(TEST_REDIS_URL);

  beforeAll(async () => {
    await connectTestRedis(redis);
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  afterAll(async () => {
    await redis.quit().catch(() => undefined);
  });

  it("appends a change as one stream entry", async () => {
    const publish = createStreamPublisher(redis);

    await publish({ kind: "activity", activityId: 3, releaseId: 42 });

    const entries = await redis.xrange(STREAM_KEY, "-", "+");
    expect(entries).toHaveLength(1);
    expect(JSON.parse(entries[0]?.[1]?.[1] ?? "null")).toEqual({ kind: "activity", activityId: 3, releaseId: 42 });
  });

  it("keeps at most 10,000 entries", async () => {
    const publish = createStreamPublisher(redis);
    const pipeline = redis.pipeline();
    for (let index = 0; index < 10_005; index += 1) {
      pipeline.xadd(STREAM_KEY, "*", "change", JSON.stringify({ kind: "batch", batchId: `b${index}` }));
    }
    await pipeline.exec();

    await publish({ kind: "release", releaseId: 1 });

    expect(await redis.xlen(STREAM_KEY)).toBe(10_000);
  });
});
