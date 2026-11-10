// After a timeout, skip Redis until this elapses so list routes are not blocked on every 5s commandTimeout.
export const REDIS_GUARD_RETRY_MS = 2_000;

// Shared by the Redis-backed stores. A call that fails resolves to its fallback instead of throwing, so a Redis outage
// never stops a download. Each outage logs once, not once per call.
export const createRedisGuard = (label: string, log: (message: string) => void) => {
  let down = false;
  let retryAfterMs = 0;
  return <T>(fallback: T, work: () => Promise<T>): Promise<T> => {
    if (down && Date.now() < retryAfterMs) return Promise.resolve(fallback);
    return work().then(
      (result) => {
        down = false;
        return result;
      },
      (error: unknown) => {
        if (!down) log(`${label} paused: Redis unavailable (${error instanceof Error ? error.message : String(error)})`);
        down = true;
        retryAfterMs = Date.now() + REDIS_GUARD_RETRY_MS;
        return fallback;
      },
    );
  };
};

export type ExecResults = [Error | null, unknown][] | null;

// ioredis does not reject a transaction when one command fails. Check each result.
export const assertAllOk = (results: ExecResults): void => {
  if (results === null) throw new Error("Redis transaction was discarded");
  for (const [error] of results) {
    if (error) throw error;
  }
};
