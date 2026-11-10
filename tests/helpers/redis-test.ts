import type { Redis } from "ioredis";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until lazyConnect clients are usable (parallel vitest file startup otherwise races connect). */
export const connectTestRedis = async (redis: Redis, timeoutMs = 5_000): Promise<void> => {
  if (redis.status === "connecting" || redis.status === "wait" || redis.status === "end") {
    await redis.connect().catch(() => undefined);
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await redis.ping();
      return;
    } catch {
      await sleep(25);
    }
  }
  throw new Error(`Redis did not become ready (status=${redis.status})`);
};
