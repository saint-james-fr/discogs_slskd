import { EventEmitter } from "node:events";
import type { DatabaseSync } from "node:sqlite";

import type { LiveChange } from "./events.ts";

// The live-change journal, formerly a Redis stream.
//
// The browser has no polling: it holds one socket, and the server pushes what changed. That contract is unchanged.
// What changes is the transport. Redis needed a stream because it is a separate process reading what another process
// wrote; here there is one process, so the write and the broadcast happen together and the table exists only so a
// browser that reconnects can replay what it missed.
//
// Ordering is the id. Redis stream ids were monotonic ("<ms>-<seq>"); a SQLite AUTOINCREMENT primary key gives the
// same guarantee, and the socket already treats ids as opaque strings.

// The same bounds the Redis stream had.
export const MAX_EVENTS = 10_000;
export const MAX_EVENT_AGE_MS = 24 * 60 * 60 * 1000;
// Measured (scripts/bench-live-events-options.ts): the trim's DELETE costs 0.38 ms of every 0.42 ms an insert takes.
// Running it every 100 inserts takes an emit from 0.424 ms to 0.047 ms.
export const TRIM_EVERY = 100;

export type LiveEvent = { id: string; change: LiveChange };

type Listener = (event: LiveEvent) => void;

export type LiveJournal = {
  // Appends and broadcasts. Returns the event id, which is what a reconnecting browser resumes from.
  publish: (change: LiveChange) => string;
  subscribe: (listener: Listener) => () => void;
  // Rows above `afterId`, oldest first. Empty when the caller is already current.
  since: (afterId: string) => LiveEvent[];
  // The newest id, so a fresh page that needs no replay still knows where it is starting from.
  newestId: () => string;
  // True when the journal cannot reach back to `afterId` (too many rows written since), so the caller must refetch.
  isBeyondHorizon: (afterId: string) => boolean;
  trim: () => void;
};

const NO_EVENTS = "0";

const parseId = (id: string): number => {
  const value = Number(id);
  return Number.isFinite(value) ? value : 0;
};

// The console default is deliberate: the journal is the live-event path, so its own failure cannot be reported
// through a mechanism that writes events.
export const createLiveJournal = (db: DatabaseSync, log: (message: string) => void = console.error): LiveJournal => {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  const insert = db.prepare("INSERT INTO live_events (created_at, change) VALUES (?, ?)");
  const sinceStmt = db.prepare("SELECT id, change FROM live_events WHERE id > ? ORDER BY id");
  const newestStmt = db.prepare("SELECT MAX(id) AS id FROM live_events");
  const oldestStmt = db.prepare("SELECT MIN(id) AS id FROM live_events");
  const trimCount = db.prepare("DELETE FROM live_events WHERE id <= (SELECT MAX(id) FROM live_events) - ?");
  const trimAge = db.prepare("DELETE FROM live_events WHERE created_at < ?");

  let sinceTrim = 0;

  const trim = (): void => {
    sinceTrim = 0;
    trimCount.run(MAX_EVENTS);
    trimAge.run(new Date(Date.now() - MAX_EVENT_AGE_MS).toISOString());
  };

  const newestId = (): string => {
    const row = newestStmt.get() as { id: number | null };
    return row.id === null ? NO_EVENTS : String(row.id);
  };

  return {
    publish: (change) => {
      let id = NO_EVENTS;
      try {
        const inserted = insert.run(new Date().toISOString(), JSON.stringify(change));
        id = String(inserted.lastInsertRowid);
        sinceTrim += 1;
        if (sinceTrim >= TRIM_EVERY) trim();
      } catch (error) {
        // A failed journal write must not fail the business write it describes: the row is committed either way.
        // The browser is told to refetch instead, which is what the Redis path did when a publish failed.
        log(`Live event not recorded (${change.kind}): ${error instanceof Error ? error.message : String(error)}`);
        emitter.emit("resync");
        return NO_EVENTS;
      }
      emitter.emit("change", { id, change });
      return id;
    },

    subscribe: (listener) => {
      emitter.on("change", listener);
      return () => emitter.off("change", listener);
    },

    since: (afterId) => {
      const rows = sinceStmt.all(parseId(afterId)) as { id: number; change: string }[];
      const events: LiveEvent[] = [];
      for (const row of rows) {
        try {
          events.push({ id: String(row.id), change: JSON.parse(row.change) as LiveChange });
        } catch {
          // A row we cannot parse is a row we cannot replay. Skip it rather than break the whole catch-up.
        }
      }
      return events;
    },

    newestId,

    // With a bounded journal, "beyond the horizon" means the gap cannot be closed by replay: either the row the
    // browser last saw has been trimmed away, or more than MAX_EVENTS rows were written since.
    isBeyondHorizon: (afterId) => {
      const target = parseId(afterId);
      if (target === 0) return false;
      const oldest = (oldestStmt.get() as { id: number | null }).id;
      const newest = (newestStmt.get() as { id: number | null }).id;
      // Nothing left to replay at all.
      if (oldest === null || newest === null) return false;
      if (target < oldest) return true;
      return newest - target > MAX_EVENTS;
    },

    trim,
  };
};
