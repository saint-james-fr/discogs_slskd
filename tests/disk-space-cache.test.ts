import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { createCachedFreeSpaceReader, readDiskSpace, type FreeSpaceReader } from "../src/downloads/disk-guard.ts";
import { readVolumeReachability } from "../src/downloads/volume-reachability.ts";

// The disk guard is read from the poll loop, every queue call and Auto Hunt's sweep. On a network volume a single
// statfs can block the event loop for hundreds of milliseconds, so the point of the cache is not CPU: it is that
// a burst of callers in the same few seconds produces one filesystem call, not one each.
describe("free space caching", () => {
  it("answers repeated reads for the same path from one call", async () => {
    let calls = 0;
    const counting: FreeSpaceReader = () => {
      calls += 1;
      return { freeBytes: 1_000, totalBytes: 10_000 };
    };
    const cached = createCachedFreeSpaceReader(60_000, counting);

    expect(cached("/a")).toEqual({ freeBytes: 1_000, totalBytes: 10_000 });
    expect(cached("/a")).toEqual({ freeBytes: 1_000, totalBytes: 10_000 });
    expect(calls).toBe(1);
  });

  it("caches per path, so two volumes are not confused with each other", async () => {
    let calls = 0;
    const counting: FreeSpaceReader = (dir) => {
      calls += 1;
      return dir === "/small" ? { freeBytes: 1, totalBytes: 1 } : { freeBytes: 9, totalBytes: 9 };
    };
    const cached = createCachedFreeSpaceReader(60_000, counting);
    expect(cached("/small")?.freeBytes).toBe(1);
    expect(cached("/big")?.freeBytes).toBe(9);
    expect(calls).toBe(2);
  });

  it("caches a failure too, so a dead volume is not re-probed by every caller in the window", async () => {
    let calls = 0;
    const failing: FreeSpaceReader = () => {
      calls += 1;
      return null;
    };
    const cached = createCachedFreeSpaceReader(60_000, failing);
    expect(cached("/gone")).toBeNull();
    expect(cached("/gone")).toBeNull();
    expect(calls).toBe(1);
  });

  // A zero TTL is the "always ask" configuration, which is what a one-shot check wants.
  it("re-probes once the window has passed", async () => {
    let calls = 0;
    const counting: FreeSpaceReader = () => {
      calls += 1;
      return { freeBytes: calls, totalBytes: calls };
    };
    const cached = createCachedFreeSpaceReader(0, counting);
    cached("/a");
    cached("/a");
    expect(calls).toBe(2);
  });
});

describe("disk space with a cached reader", () => {
  let root: string;
  let db: DatabaseSync;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "disk-cache-"));
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  // A reader that blocks (or fails) must not be retried once per caller: the report reuses the answer it just got.
  it("reports the same numbers for both volumes from one probe each", async () => {
    let calls = 0;
    const read: FreeSpaceReader = () => {
      calls += 1;
      return { freeBytes: 500 * 1024 ** 3, totalBytes: 1_000 * 1024 ** 3 };
    };
    const report = readDiskSpace(db, { downloadsDir: join(root, "d"), libraryDir: join(root, "l") }, read);
    expect(report.volumes).toHaveLength(2);
    expect(report.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("treats an unreadable volume as unknown rather than empty", async () => {
    const read: FreeSpaceReader = () => null;
    const report = readDiskSpace(db, { downloadsDir: join(root, "d"), libraryDir: join(root, "l") }, read);
    expect(report.volumes.every((volume) => volume.freeBytes === null)).toBe(true);
    // Unknown never fails the guard: a folder that cannot be read must not block a download.
    expect(report.ok).toBe(true);
    expect(report.tightest).toBeNull();
  });

  it("reports both paths unreachable when the reader cannot answer", async () => {
    const read: FreeSpaceReader = () => null;
    const report = await readVolumeReachability(
      { downloadsDir: join(root, "d"), libraryDir: join(root, "l"), incompleteDir: "" },
      read,
    );
    expect(report.ok).toBe(false);
  });
});
