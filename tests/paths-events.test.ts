import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import type { DownloadDeps } from "../src/downloads/deps.ts";
import { createDownloadService } from "../src/downloads/download-service.ts";
import type { FreeSpaceReader } from "../src/downloads/disk-guard.ts";
import { setChangePublisher, type LiveChange } from "../src/live/events.ts";
import { createMemoryTelemetry } from "./helpers/memory-telemetry.ts";

// A volume outage used to be silent: the server logged it, but the shell only refreshed on release/batch events, and
// while paths are offline no release events are produced. The fix is one `paths` event per transition.

describe("volume reachability events", () => {
  let tmp: string;
  let db: DatabaseSync;
  let published: LiveChange[];
  // Toggled by the tests: true means "the volume answers statfs".
  let volumeUp = true;

  const read: FreeSpaceReader = () => (volumeUp ? { freeBytes: 500 * 1024 ** 3, totalBytes: 1000 * 1024 ** 3 } : null);

  const deps = (): DownloadDeps =>
    ({
      db,
      client: { getBatch: async () => ({ transfers: [] }), getServer: async () => ({}) } as never,
      telemetry: createMemoryTelemetry(),
      clock: { skippedUsernames: async () => [], remainingSkipMs: async () => 0 } as never,
      downloadsDir: join(tmp, "downloads"),
      incompleteDir: join(tmp, "incomplete"),
      libraryDir: join(tmp, "library"),
      freeSpace: read,
    }) as never;

  const serviceOf = (): ReturnType<typeof createDownloadService> =>
    createDownloadService(deps(), { onAutoRetryExhausted: () => undefined });

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "paths-events-"));
    for (const dir of ["downloads", "incomplete", "library"]) mkdirSync(join(tmp, dir), { recursive: true });
    db = new DatabaseSync(":memory:");
    createSchema(db);
    published = [];
    setChangePublisher(async (change) => {
      published.push(change);
    });
    volumeUp = true;
  });

  afterEach(() => {
    setChangePublisher(async () => {});
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const pathsEvents = (): LiveChange[] => published.filter((change) => change.kind === "paths");

  it("stays quiet while the volume is reachable", async () => {
    const service = serviceOf();
    await service.pollOnce();
    await service.pollOnce();
    expect(pathsEvents()).toEqual([]);
  });

  it("emits one unreachable event when the volume goes away, and not one per poll", async () => {
    const service = serviceOf();
    await service.pollOnce();
    volumeUp = false;

    await service.pollOnce();
    await service.pollOnce();
    await service.pollOnce();

    const events = pathsEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "paths", reachable: false });
    // The message has to name the folders, because it becomes the banner text.
    expect((events[0] as { message: string }).message).toMatch(/folder could not be read/);
  });

  it("emits a reachable event when the volume comes back, so the banner can clear", async () => {
    const service = serviceOf();
    await service.pollOnce();
    volumeUp = false;
    await service.pollOnce();
    volumeUp = true;
    await service.pollOnce();

    expect(pathsEvents().map((change) => (change as { reachable: boolean }).reachable)).toEqual([false, true]);
  });

  it("does not repeat the recovery event on later polls", async () => {
    const service = serviceOf();
    await service.pollOnce();
    volumeUp = false;
    await service.pollOnce();
    volumeUp = true;
    await service.pollOnce();
    await service.pollOnce();

    expect(pathsEvents()).toHaveLength(2);
  });

  it("reports a second outage after a recovery as a new transition", async () => {
    const service = serviceOf();
    await service.pollOnce();
    for (const up of [false, true, false]) {
      volumeUp = up;
      await service.pollOnce();
    }
    expect(pathsEvents().map((change) => (change as { reachable: boolean }).reachable)).toEqual([false, true, false]);
  });
});
