import type { DatabaseSync } from "node:sqlite";

// Offline skips for peers, formerly Redis hashes. A skipped peer accrues time while this process runs and is
// skipped until that time reaches its window. A tick that cannot write adds nothing, so the clock pauses during an
// outage rather than counting it (KTD1).

export const SKIP_TICK_MS = 5_000;
// A tick counts at most this much time. A longer gap inside a running process (a laptop sleep) is not offline time.
export const MAX_TICK_STEP_MS = 10_000;

export type ClockStoreDeps = {
  db: DatabaseSync;
  now: () => number;
  // The first tick counts from here, so time before this process started is never counted (R2).
  startedAt: number;
  log?: (message: string) => void;
};

// Every method resolves even when a write fails. Reads fail open (not skipped), and writes are logged and dropped.
export type ClockStore = {
  skipPeer: (username: string, windowMs: number) => Promise<void>;
  clearSkips: (usernames: string[]) => Promise<void>;
  // Returns how many skips were cleared, or null when the store could not be read (nothing was cleared).
  clearAllSkips: () => Promise<number | null>;
  // Time left on a peer's skip, 0 when it is not skipped.
  remainingSkipMs: (username: string) => Promise<number>;
  isSkipped: (username: string) => Promise<boolean>;
  // Every peer skipped right now, in one read. A failed read yields an empty list, so callers fall open and treat
  // nobody as skipped (R17), exactly as remainingSkipMs does.
  skippedUsernames: () => Promise<string[]>;
  tick: () => Promise<void>;
};

type SkipRow = { username: string; accrued_ms: number; window_ms: number };

export const createClockStore = (deps: ClockStoreDeps): ClockStore => {
  const { db, now } = deps;
  const log = deps.log ?? ((message: string) => console.warn(message));
  let lastTickAt = deps.startedAt;
  let down = false;

  const guard = <T>(fallback: T, work: () => T): Promise<T> => {
    try {
      const result = work();
      down = false;
      return Promise.resolve(result);
    } catch (error) {
      if (!down) log(`Offline peer clock paused: ${error instanceof Error ? error.message : String(error)}`);
      down = true;
      return Promise.resolve(fallback);
    }
  };

  const readOne = db.prepare("SELECT accrued_ms, window_ms FROM peer_skips WHERE username = ?");
  const readAll = db.prepare("SELECT username FROM peer_skips");
  const upsertSkip = db.prepare(
    `INSERT INTO peer_skips (username, accrued_ms, window_ms) VALUES (?, 0, ?)
     ON CONFLICT(username) DO UPDATE SET accrued_ms = 0, window_ms = excluded.window_ms`,
  );
  const removeSkip = db.prepare("DELETE FROM peer_skips WHERE username = ?");
  const accrue = db.prepare("UPDATE peer_skips SET accrued_ms = accrued_ms + ? WHERE username = ?");
  const countSkips = db.prepare("SELECT COUNT(*) AS n FROM peer_skips");

  const remainingSkipMs = (username: string): Promise<number> =>
    guard(0, () => {
      // node:sqlite returns undefined, never null, when no row matches. Checking for null here threw on every peer
      // that was not skipped, which the error log caught as "reading 'window_ms'".
      const row = readOne.get(username) as { accrued_ms: number; window_ms: number } | undefined;
      if (row === undefined) return 0;
      return Math.max(0, row.window_ms - row.accrued_ms);
    });

  return {
    skipPeer: (username, windowMs) =>
      guard(undefined, () => {
        upsertSkip.run(username, windowMs);
      }),

    clearSkips: (usernames) =>
      guard(undefined, () => {
        for (const username of usernames) removeSkip.run(username);
      }),

    clearAllSkips: () =>
      guard<number | null>(null, () => {
        const count = (countSkips.get() as { n: number }).n;
        db.exec("DELETE FROM peer_skips");
        return count;
      }),

    remainingSkipMs,
    isSkipped: async (username) => (await remainingSkipMs(username)) > 0,
    skippedUsernames: () =>
      guard<string[]>([], () => (readAll.all() as { username: string }[]).map((row) => row.username)),

    tick: async () => {
      const current = now();
      const stepMs = Math.min(Math.max(current - lastTickAt, 0), MAX_TICK_STEP_MS);
      // Moves on even when the write fails, so an outage is never counted later.
      lastTickAt = current;
      if (stepMs <= 0) return;
      await guard(undefined, () => {
        const rows = db.prepare("SELECT username, accrued_ms, window_ms FROM peer_skips").all() as SkipRow[];
        if (rows.length === 0) return;
        // One transaction: a tick touches every skipped peer, and this runs every five seconds.
        db.exec("BEGIN");
        try {
          for (const row of rows) {
            const next = row.accrued_ms + stepMs;
            if (next >= row.window_ms) removeSkip.run(row.username);
            else accrue.run(stepMs, row.username);
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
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
