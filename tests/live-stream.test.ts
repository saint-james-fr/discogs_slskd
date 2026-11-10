import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { LiveChange } from "../src/live/events.ts";
import {
  createRedis,
  createStreamPublisher,
  resyncOnFailure,
  startStreamReader,
  STREAM_KEY,
} from "../src/live/stream.ts";
import { connectTestRedis } from "./helpers/redis-test.ts";

// Real Redis. Database 13, so it does not share a stream with the other suites that run in parallel.
const TEST_REDIS_URL = process.env["REDIS_TEST_STREAM_URL"] ?? "redis://localhost:6380/13";

describe("stream reader at startup", () => {
  const redis = createRedis(TEST_REDIS_URL);
  const reader = createRedis(TEST_REDIS_URL);

  beforeAll(async () => {
    await connectTestRedis(redis);
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  afterAll(async () => {
    await redis.quit().catch(() => undefined);
  });

  it("starts without an outage when started before the connection opens", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onChange = vi.fn<(id: string, change: LiveChange) => void>();
    const onRecovered = vi.fn();

    // Same order as server.ts: connect is not awaited, and the reader starts at once.
    void reader.connect();
    const stop = startStreamReader({ redis: reader, onChange, onRecovered });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await createStreamPublisher(redis)({ kind: "batch", batchId: "b1" });

    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange.mock.calls[0]?.[1]).toEqual({ kind: "batch", batchId: "b1" });
    expect(onRecovered).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(await redis.xlen(STREAM_KEY)).toBe(1);

    stop();
    error.mockRestore();
  });

  it("publishes without failing when the write happens before the connection opens", async () => {
    // Same order as server.ts: connect is not awaited, and a resumed batch publishes at once.
    const late = createRedis(TEST_REDIS_URL);
    void late.connect();

    await createStreamPublisher(late)({ kind: "batch", batchId: "early" });

    expect(await redis.xlen(STREAM_KEY)).toBe(1);
    late.disconnect();
  });

  it("rejects when Redis cannot take the write, so the failure is logged rather than lost", async () => {
    // Nothing listens on port 1, and the connection is never opened, so every command fails.
    const dead = createRedis("redis://127.0.0.1:1", 1_000);
    dead.on("error", () => undefined);

    await expect(createStreamPublisher(dead)({ kind: "batch", batchId: "lost" })).rejects.toThrow();
    dead.disconnect();
  });

  it("tells every browser to resync when a publish fails", async () => {
    const dead = createRedis("redis://127.0.0.1:1", 1_000);
    dead.on("error", () => undefined);
    const resyncAll = vi.fn();

    const publish = resyncOnFailure(createStreamPublisher(dead), resyncAll);
    await expect(publish({ kind: "batch", batchId: "lost" })).rejects.toThrow();
    expect(resyncAll).toHaveBeenCalledTimes(1);
    dead.disconnect();
  });

  it("does not resync when the publish succeeds", async () => {
    const resyncAll = vi.fn();
    await resyncOnFailure(createStreamPublisher(redis), resyncAll)({ kind: "batch", batchId: "ok" });
    expect(resyncAll).not.toHaveBeenCalled();
  });
});
