import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import {
  activityRetention,
  logActivity,
  recentErrors,
  reportError,
  resetErrorDedupeForTests,
} from "../src/monitor/activity-log.ts";

// Errors used to be console.error calls, which a Finder-launched app sends to launchd where nobody can read them.
// These cover the four properties that make the replacement trustworthy: it records, it keeps stacks, it is bounded,
// and it cannot turn a transient fault into a permanent write load.

describe("reportError", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
    resetErrorDedupeForTests();
    // The mirror to the terminal is intentional; silence it so the test output stays readable.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  const rows = (): { level: string; scope: string; message: string; detail: string | null }[] =>
    db.prepare("SELECT level, scope, message, detail FROM activity_log ORDER BY id").all() as never;

  it("writes an error row with the stack, which console.error threw away", () => {
    const failure = new Error("connection reset");
    const wrote = reportError(db, { scope: "system", message: "Download poll failed", error: failure });

    expect(wrote).toBe(true);
    const [row] = rows();
    expect(row).toMatchObject({ level: "error", scope: "system" });
    // The message names the cause so a row read on its own is actionable.
    expect(row?.message).toBe("Download poll failed: connection reset");
    expect(row?.detail).toContain("connection reset");
    expect(row?.detail).toMatch(/at /);
  });

  it("still records when there is no Error object", () => {
    reportError(db, { scope: "system", message: "Redis state could not be moved", error: "boom" });
    const [row] = rows();
    expect(row?.message).toBe("Redis state could not be moved");
    expect(row?.detail).toBe("boom");
  });

  it("records one row per message per minute, so a failing poll loop cannot flood the table", () => {
    const start = 1_000_000;
    // A poll tick every three seconds for a minute is twenty failures.
    for (let i = 0; i < 20; i += 1) {
      reportError(db, { scope: "system", message: "Download poll failed", error: new Error("x"), nowMs: start + i * 3_000 });
    }
    expect(rows()).toHaveLength(1);

    // After the window, the next failure is recorded again.
    const wrote = reportError(db, {
      scope: "system",
      message: "Download poll failed",
      error: new Error("x"),
      nowMs: start + 61_000,
    });
    expect(wrote).toBe(true);
    expect(rows()).toHaveLength(2);
  });

  it("does not suppress a different message in the same window", () => {
    reportError(db, { scope: "system", message: "A", nowMs: 0 });
    reportError(db, { scope: "system", message: "B", nowMs: 1 });
    expect(rows()).toHaveLength(2);
  });

  it("never throws when the store itself is broken", () => {
    db.exec("DROP TABLE activity_log");
    expect(() => reportError(db, { scope: "system", message: "anything", error: new Error("x") })).not.toThrow();
  });
});

describe("activity retention", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  const count = (): number => (db.prepare("SELECT COUNT(*) AS n FROM activity_log").get() as { n: number }).n;

  it("drops entries older than the time window, which a count cap alone would keep", () => {
    // An entry from before the window: the count cap would happily retain it because the table is small.
    db.prepare(
      "INSERT INTO activity_log (created_at, level, scope, release_id, message) VALUES (?, 'info', 'search', NULL, 'ancient')",
    ).run(new Date(Date.now() - (activityRetention.keepDays + 1) * 24 * 60 * 60 * 1000).toISOString());
    expect(count()).toBe(1);

    logActivity(db, { level: "info", scope: "search", releaseId: null, message: "now" });
    // The old row is gone; only the new one remains.
    expect(count()).toBe(1);
    expect((db.prepare("SELECT message FROM activity_log").get() as { message: string }).message).toBe("now");
  });

  it("keeps a recent entry even when the table is otherwise busy", () => {
    for (let i = 0; i < 50; i += 1) {
      logActivity(db, { level: "info", scope: "search", releaseId: null, message: `line ${i}` });
    }
    expect(count()).toBe(50);
  });

  it("truncates a very long stack so one bad error cannot bloat the table", () => {
    const huge = "x".repeat(10_000);
    logActivity(db, { level: "error", scope: "system", releaseId: null, message: "big", detail: huge });
    const detail = (db.prepare("SELECT detail FROM activity_log").get() as { detail: string }).detail;
    expect(detail.length).toBeLessThan(2_100);
    expect(detail.endsWith("… (truncated)")).toBe(true);
  });
});

describe("recentErrors", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  it("returns only errors since the cutoff, newest first", () => {
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare(
      "INSERT INTO activity_log (created_at, level, scope, release_id, message) VALUES (?, 'error', 'system', NULL, 'old failure')",
    ).run(old);
    logActivity(db, { level: "info", scope: "search", releaseId: null, message: "not an error" });
    logActivity(db, { level: "error", scope: "system", releaseId: null, message: "recent failure" });

    const since = new Date(Date.now() - 60_000).toISOString();
    const found = recentErrors(db, since);
    expect(found.map((entry) => entry.message)).toEqual(["recent failure"]);
  });
});
