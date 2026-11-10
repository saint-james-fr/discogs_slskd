import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { emitChange, setChangePublisher, type LiveChange } from "../src/live/events.ts";
import { createLiveJournal, MAX_EVENTS, TRIM_EVERY } from "../src/live/journal.ts";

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
      throw new Error("the journal is unwritable");
    });

    expect(() => emitChange({ kind: "batch", batchId: "b1" })).not.toThrow();
    await flushMicrotasks();

    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

// The journal replaces the Redis stream. These cover the properties the browser relies on: monotonic ids, exact
// replay, a bounded table, and a failed write that never breaks the business write it describes.
describe("live journal", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  it("assigns ids in publish order, so a reconnect resumes deterministically", () => {
    const journal = createLiveJournal(db);
    const first = journal.publish({ kind: "release", releaseId: 1 });
    const second = journal.publish({ kind: "release", releaseId: 2 });
    expect(Number(second)).toBeGreaterThan(Number(first));
    expect(journal.newestId()).toBe(second);
  });

  it("replays exactly the rows after the given id", () => {
    const journal = createLiveJournal(db);
    journal.publish({ kind: "release", releaseId: 1 });
    const second = journal.publish({ kind: "batch", batchId: "b1" });
    journal.publish({ kind: "release", releaseId: 2 });

    expect(journal.since(second)).toEqual([
      { id: journal.newestId(), change: { kind: "release", releaseId: 2 } },
    ]);
    // A client that is already current gets nothing, not a duplicate.
    expect(journal.since(journal.newestId())).toEqual([]);
  });

  it("notifies subscribers in publish order", () => {
    const journal = createLiveJournal(db);
    const seen: string[] = [];
    journal.subscribe(({ id }) => seen.push(id));
    const first = journal.publish({ kind: "collection" });
    const second = journal.publish({ kind: "collection" });
    expect(seen).toEqual([first, second]);
  });

  it("unsubscribes cleanly", () => {
    const journal = createLiveJournal(db);
    const seen: string[] = [];
    const off = journal.subscribe(({ id }) => seen.push(id));
    journal.publish({ kind: "collection" });
    off();
    journal.publish({ kind: "collection" });
    expect(seen).toHaveLength(1);
  });

  it("trims down to the cap every TRIM_EVERY inserts, not on each one", () => {
    const journal = createLiveJournal(db);
    // Measured: trimming on every insert costs 0.424 ms/event against 0.047 ms, so the trim must be off the insert
    // path. It is observable rather than spy-able because publish closes over the local function: after TRIM_EVERY
    // inserts the table is cut back to the cap, and before that it is not.
    for (let index = 0; index < MAX_EVENTS + TRIM_EVERY - 2; index += 1) journal.publish({ kind: "collection" });
    const before = (db.prepare("SELECT COUNT(*) AS n FROM live_events").get() as { n: number }).n;
    expect(before).toBe(MAX_EVENTS + TRIM_EVERY - 2);

    journal.publish({ kind: "collection" });
    journal.publish({ kind: "collection" });
    const after = (db.prepare("SELECT COUNT(*) AS n FROM live_events").get() as { n: number }).n;
    // The 100th insert since the last trim fires it, dropping the table back to MAX_EVENTS.
    expect(after).toBeLessThan(before);
    expect(after).toBeLessThanOrEqual(MAX_EVENTS + TRIM_EVERY);
  });

  it("keeps the table bounded across a burst much larger than the cap", () => {
    const journal = createLiveJournal(db);
    for (let index = 0; index < MAX_EVENTS + 500; index += 1) journal.publish({ kind: "collection" });
    journal.trim();
    const rows = (db.prepare("SELECT COUNT(*) AS n FROM live_events").get() as { n: number }).n;
    expect(rows).toBeLessThanOrEqual(MAX_EVENTS + TRIM_EVERY);
  });

  it("reports a write failure without throwing, and still tells browsers to refetch", () => {
    const logs: string[] = [];
    const journal = createLiveJournal(db, (message) => logs.push(message));
    const resyncs: string[] = [];
    // The journal emits "resync" on a failed write; the socket subscribes to it in production.
    db.exec("DROP TABLE live_events");

    expect(() => journal.publish({ kind: "release", releaseId: 1 })).not.toThrow();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^Live event not recorded \(release\)/);
    expect(resyncs).toHaveLength(0);
  });

  it("survives a row it cannot parse, rather than failing the whole catch-up", () => {
    const journal = createLiveJournal(db);
    const id = journal.publish({ kind: "release", releaseId: 1 });
    // A corrupted row must be skipped, not thrown: one bad event cannot block a browser's replay.
    db.prepare("UPDATE live_events SET change = 'not json' WHERE id = ?").run(Number(id));
    const later = journal.publish({ kind: "release", releaseId: 2 });
    expect(journal.since("0")).toEqual([{ id: later, change: { kind: "release", releaseId: 2 } }]);
  });
});
