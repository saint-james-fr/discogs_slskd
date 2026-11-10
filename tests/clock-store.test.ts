import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { createClockStore, MAX_TICK_STEP_MS, SKIP_TICK_MS } from "../src/downloads/clock-store.ts";

// The offline-peer clock used to be Redis hashes. These assert the SQLite replacement keeps the two behaviours that
// matter: time only accrues while the process runs, and an unreadable store pauses the clock instead of counting the
// outage as offline time.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

describe("offline peer clock store", () => {
  let db: DatabaseSync;
  let clock = 0;
  let logs: string[] = [];

  const storeAt = (startedAt: number) =>
    createClockStore({ db, now: () => clock, startedAt, log: (message) => logs.push(message) });

  const accruedOf = (username: string): string | null => {
    const row = db.prepare("SELECT accrued_ms FROM peer_skips WHERE username = ?").get(username) as
      | { accrued_ms: number }
      | undefined;
    return row === undefined ? null : String(row.accrued_ms);
  };

  beforeEach(() => {
    clock = 0;
    logs = [];
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  it("skips a peer until its window has accrued, one tick at a time", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", MINUTE_MS);
    expect(await store.isSkipped("ghost")).toBe(true);

    // 11 ticks of 5 s give 55 s: still inside the minute.
    for (let i = 0; i < 11; i += 1) {
      clock += SKIP_TICK_MS;
      await store.tick();
    }
    expect(await store.isSkipped("ghost")).toBe(true);

    clock += SKIP_TICK_MS;
    await store.tick();
    expect(await store.isSkipped("ghost")).toBe(false);
  });

  it("counts at most 10 seconds for a long gap inside a running process", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", 30 * MINUTE_MS);

    clock += 2 * HOUR_MS;
    await store.tick();

    expect(accruedOf("ghost")).toBe(String(MAX_TICK_STEP_MS));
    expect(await store.isSkipped("ghost")).toBe(true);
  });

  it("keeps accrued time across a restart and counts nothing for the time the app was down", async () => {
    const first = storeAt(0);
    await first.skipPeer("ghost", HOUR_MS);
    for (let i = 0; i < 6; i += 1) {
      clock += SKIP_TICK_MS;
      await first.tick();
    }
    expect(accruedOf("ghost")).toBe("30000");

    // The app stops for two hours. Its next process starts counting from its own start.
    clock += 2 * HOUR_MS;
    const second = storeAt(clock);
    clock += SKIP_TICK_MS;
    await second.tick();

    expect(accruedOf("ghost")).toBe("35000");
    expect(await second.isSkipped("ghost")).toBe(true);
  });

  it("pauses when the store cannot be written and resumes where it stopped", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", HOUR_MS);
    clock += SKIP_TICK_MS;
    await store.tick();
    expect(accruedOf("ghost")).toBe("5000");

    // Dropping the table makes every statement fail, which is the analogue of a Redis outage.
    db.exec("DROP TABLE peer_skips");
    clock += 10 * MINUTE_MS;
    await expect(store.tick()).resolves.toBeUndefined();

    createSchema(db);
    db.prepare("INSERT INTO peer_skips (username, accrued_ms, window_ms) VALUES ('ghost', 5000, ?)").run(HOUR_MS);
    clock += SKIP_TICK_MS;
    await store.tick();
    // The outage added nothing: only the 5 s since the last tick counts.
    expect(accruedOf("ghost")).toBe("10000");
  });

  it("fails open on a storage failure: nothing throws, the peer is not skipped, and one line is logged", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", HOUR_MS);

    db.exec("DROP TABLE peer_skips");
    expect(await store.isSkipped("ghost")).toBe(false);
    expect(await store.isSkipped("ghost")).toBe(false);
    await expect(store.skipPeer("other", HOUR_MS)).resolves.toBeUndefined();
    expect(logs).toHaveLength(1);

    createSchema(db);
    await store.skipPeer("ghost", HOUR_MS);
    expect(await store.isSkipped("ghost")).toBe(true);
  });

  it("clears one skip for a peer that answered, and clears every skip at once", async () => {
    const store = storeAt(0);
    await store.skipPeer("alpha", HOUR_MS);
    await store.skipPeer("beta", HOUR_MS);
    await store.skipPeer("gamma", HOUR_MS);

    await store.clearSkips(["alpha"]);
    expect(await store.isSkipped("alpha")).toBe(false);
    expect(await store.isSkipped("beta")).toBe(true);

    expect(await store.clearAllSkips()).toBe(2);
    expect(await store.isSkipped("beta")).toBe(false);
    expect(await store.isSkipped("gamma")).toBe(false);
    expect(await store.clearAllSkips()).toBe(0);
  });

  it("reports the time left on a skip, which is 0 for a peer that is not skipped", async () => {
    const store = storeAt(0);
    await store.skipPeer("ghost", HOUR_MS);
    for (let i = 0; i < 20; i += 1) {
      clock += SKIP_TICK_MS;
      await store.tick();
    }

    expect(await store.remainingSkipMs("ghost")).toBe(HOUR_MS - 100_000);
    // node:sqlite's get() returns undefined, not null, when no row matches. Reading a property off that threw for
    // every peer that was not skipped, so this is a regression test, not a formality.
    expect(await store.remainingSkipMs("nobody")).toBe(0);
  });

  it("does not log an error for a peer that was never skipped", async () => {
    const store = storeAt(0);
    expect(await store.isSkipped("never-seen")).toBe(false);
    expect(await store.skippedUsernames()).toEqual([]);
    expect(logs).toEqual([]);
  });

  it("lists the peers skipped right now", async () => {
    const store = storeAt(0);
    await store.skipPeer("alpha", HOUR_MS);
    await store.skipPeer("beta", HOUR_MS);
    expect((await store.skippedUsernames()).sort()).toEqual(["alpha", "beta"]);
  });
});
