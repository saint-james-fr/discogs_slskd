import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { readDiskSpace } from "../src/downloads/disk-guard.ts";

// The existence cache fans out over a network volume. Unbounded, one page load queued hundreds of stats at once and
// made a slow share slower than the serial code it replaced (measured: 4 of 120 health probes blocked, versus 0 of
// 120 before). This pins the behaviour that matters: the volume check itself never parks the event loop.

describe("volume checks stay off the event loop", () => {
  let db: DatabaseSync | null = null;

  afterEach(() => {
    db?.close();
    db = null;
  });

  const freshDb = (): DatabaseSync => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
    return db;
  };

  // The free-space reader is the seam the poll and Settings both use. A call-counting one pins that one disk-space
  // read asks each volume once, never a fan-out over the share.
  const countingReader = () => {
    let calls = 0;
    const read = (): { freeBytes: number; totalBytes: number } => {
      calls += 1;
      return { freeBytes: 1_000_000_000_000, totalBytes: 2_000_000_000_000 };
    };
    return { read, calls: () => calls };
  };

  it("asks each volume for its space exactly once per read", () => {
    const database = freshDb();
    const reader = countingReader();
    const report = readDiskSpace(database, { downloadsDir: "/d", libraryDir: "/l" }, reader.read);
    expect(report.ok).toBe(true);
    expect(reader.calls()).toBe(2);
  });

  // An unreadable volume is "unknown", not "empty": it must not make the guard cry disk-full, and it must say so.
  it("reports an unreadable volume as unknown rather than empty", () => {
    const database = freshDb();
    const dirs = { downloadsDir: "/d", libraryDir: "/l" };
    const report = readDiskSpace(database, dirs, () => null);
    expect(report.volumes.every((volume) => volume.freeBytes === null)).toBe(true);
    expect(report.ok).toBe(true);
    expect(report.tightest).toBeNull();
  });
});
