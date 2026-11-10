import { Redis } from "ioredis";

import type { ChangePublisher, LiveChange } from "./events.ts";

export const STREAM_KEY = "live:changes";
const MAX_ENTRIES = 10_000;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 15_000;
const BLOCK_MS = 5_000;
const CONNECTING_POLL_MS = 50;

// The reader's XREAD blocks for BLOCK_MS, so its timeout has to be longer than that.
export const READER_TIMEOUT_MS = BLOCK_MS + 5_000;
// Shared writer (telemetry, clock, publish): fail fast so list routes are not held for 5s on a stalled socket.
export const WRITER_COMMAND_TIMEOUT_MS = 1_500;
const COMMAND_TIMEOUT_MS = 5_000;

// A dedicated connection with no offline queue: a command against a dead connection fails at once, and emitChange logs it.
// The timeout matters too: a stopped Redis behind a port forwarder can leave the socket open with no reply.
export const createRedis = (url: string, commandTimeoutMs = COMMAND_TIMEOUT_MS): Redis =>
  new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    commandTimeout: commandTimeoutMs,
  });

// A timed-out command means the connection is dead even though ioredis still thinks it is open. Dropping it makes
// ioredis open a new one, which fails fast while Redis is down and succeeds when it is back.
const dropIfStalled = (redis: Redis, error: unknown): void => {
  if (error instanceof Error && error.message === "Command timed out") redis.disconnect(true);
};

// Redis stream ids are "<ms>-<seq>". Compare numerically, since "10-0" sorts before "9-0" as text.
export const compareStreamIds = (a: string, b: string): number => {
  const [aMs = "0", aSeq = "0"] = a.split("-");
  const [bMs = "0", bSeq = "0"] = b.split("-");
  const msDiff = Number(aMs) - Number(bMs);
  if (msDiff !== 0) return msDiff;
  return Number(aSeq) - Number(bSeq);
};

// The server starts the resume of interrupted work before the shared connection opens, so writes can arrive while
// ioredis is still connecting. Those fail at once (no offline queue), losing changes that did nothing wrong. Wait
// for that first connection, but not forever: a real outage must still fail, so browsers get told to resync.
const waitForFirstConnection = async (redis: Redis, deadlineMs = COMMAND_TIMEOUT_MS): Promise<void> => {
  const deadline = Date.now() + deadlineMs;
  while (redis.status !== "ready" && Date.now() < deadline) {
    if (redis.status === "wait" || redis.status === "end") {
      await redis.connect().catch(() => undefined);
    }
    await new Promise((resolve) => {
      setTimeout(resolve, CONNECTING_POLL_MS);
    });
  }
  if (redis.status !== "ready") {
    throw new Error("Redis is not connected");
  }
};

export const createStreamPublisher = (redis: Redis): ChangePublisher => async (change: LiveChange) => {
  await waitForFirstConnection(redis, WRITER_COMMAND_TIMEOUT_MS);
  const oldestAllowed = `${Date.now() - MAX_AGE_MS}-0`;
  // exec() resolves with one [error, result] pair per command. A failed command does not reject it, so check them.
  const results = await redis
    .pipeline()
    .xadd(STREAM_KEY, "*", "change", JSON.stringify(change))
    .xtrim(STREAM_KEY, "MAXLEN", MAX_ENTRIES)
    .xtrim(STREAM_KEY, "MINID", oldestAllowed)
    .exec();
  const failure = (results ?? []).find(([error]) => error !== null)?.[0];
  if (failure) {
    dropIfStalled(redis, failure);
    throw failure;
  }
};

// A failed publish means the stream lost the change, and the reader may not notice an outage (a port forwarder can keep
// its socket open). So every browser is told to refetch, instead of waiting for an event that never arrives.
export const resyncOnFailure =
  (publish: ChangePublisher, resyncAll: () => void): ChangePublisher =>
  async (change: LiveChange) => {
    try {
      await publish(change);
    } catch (error) {
      resyncAll();
      throw error;
    }
  };

export type StreamReaderOptions = {
  redis: Redis;
  onChange: (id: string, change: LiveChange) => void;
  // Called after Redis was unreachable and is reachable again. Events written during the outage are gone, so clients refetch.
  onRecovered: () => void;
};

// One blocking XREAD loop per process. It starts at "$", so it only delivers events written after it starts.
// Clients get older events from their own replay (see socket.ts).
export const startStreamReader = (options: StreamReaderOptions): (() => void) => {
  let stopped = false;
  let lastId = "$";
  let down = false;
  let retryMs = RETRY_MIN_MS;

  const sleep = async (ms: number): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    });

  const loop = async (): Promise<void> => {
    while (!stopped) {
      // The first connection is still opening at startup. A command now would fail with "not writeable" and be
      // taken for an outage. Wait for it. A real failure moves the status to "reconnecting", handled below.
      if (options.redis.status === "connecting") {
        await sleep(CONNECTING_POLL_MS);
        continue;
      }
      try {
        const result = await options.redis.xread("BLOCK", BLOCK_MS, "STREAMS", STREAM_KEY, lastId);
        if (down) {
          down = false;
          retryMs = RETRY_MIN_MS;
          options.onRecovered();
        }
        for (const [, entries] of result ?? []) {
          for (const [id, fields] of entries) {
            lastId = id;
            const change = JSON.parse(fields[1] ?? "null") as LiveChange;
            options.onChange(id, change);
          }
        }
      } catch (error) {
        dropIfStalled(options.redis, error);
        if (!down) {
          down = true;
          console.error("Live updates: Redis unreachable, retrying", error);
        }
        await sleep(retryMs);
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      }
    }
  };

  void loop();
  return () => {
    stopped = true;
    options.redis.disconnect();
  };
};
