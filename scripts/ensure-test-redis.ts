import { Redis } from "ioredis";

const DEFAULT_TEST_REDIS_URL =
  process.env["REDIS_TEST_PING_URL"] ?? "redis://127.0.0.1:6380";

const fail = (detail: string): never => {
  console.error(`Redis preflight failed: ${detail}`);
  console.error(`Expected test Redis at ${DEFAULT_TEST_REDIS_URL}`);
  console.error("Start it with: docker compose up -d redis");
  process.exit(1);
};

const main = async (): Promise<void> => {
  const redis = new Redis(DEFAULT_TEST_REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 2_000,
    enableOfflineQueue: false,
  });
  redis.on("error", () => {
    // connect() / ping failure surfaces via catch; suppress ioredis stderr spam.
  });

  try {
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== "PONG") fail(`unexpected PING response: ${pong}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(message);
  } finally {
    redis.disconnect();
  }
};

await main();
