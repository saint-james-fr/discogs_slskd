// Shared by the Redis-backed stores. A call that fails resolves to its fallback instead of throwing, so a Redis outage
// never stops a download. Each outage logs once, not once per call.
export const createRedisGuard = (label: string, log: (message: string) => void) => {
  let down = false;
  return <T>(fallback: T, work: () => Promise<T>): Promise<T> =>
    work().then(
      (result) => {
        down = false;
        return result;
      },
      (error: unknown) => {
        if (!down) log(`${label} paused: Redis unavailable (${error instanceof Error ? error.message : String(error)})`);
        down = true;
        return fallback;
      },
    );
};

export type ExecResults = [Error | null, unknown][] | null;

// ioredis does not reject a transaction when one command fails. Check each result.
export const assertAllOk = (results: ExecResults): void => {
  if (results === null) throw new Error("Redis transaction was discarded");
  for (const [error] of results) {
    if (error) throw error;
  }
};
