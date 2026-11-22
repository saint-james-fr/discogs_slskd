import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

import type { BatchRunner } from "../src/batches/batch-runner.ts";
import { createGapScoutScheduler } from "../src/gap-scout/scheduler.ts";
import { gapScoutSnapshot } from "../src/gap-scout/snapshot.ts";
import { SEARCH_IDLE_LOW_WATERMARK } from "../src/search/search-idle.ts";
import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import { writeSetting } from "../src/settings/store.ts";

const now = "2026-01-01T00:00:00.000Z";

describe("gap scout scheduler", () => {
  it("does not start a hunt when the search queue is at the low watermark", async () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    writeSetting(db, "gap_scout_enabled", "on");
    for (let i = 1; i <= SEARCH_IDLE_LOW_WATERMARK; i += 1) {
      db.prepare(
        "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at) VALUES (?, 'CAT', 'A', 'a', 'Title', ?, ?, ?)",
      ).run(i, RELEASE_STATUS.searching, now, now);
    }
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, partial_mix_at, created_at, updated_at) VALUES (99, 'CAT', 'Scout', 'scout', 'Album', ?, ?, ?, ?, ?)",
    ).run(
      RELEASE_STATUS.downloaded,
      JSON.stringify([{ position: "A1", title: "One" }]),
      now,
      now,
      now,
    );

    const startManual = vi.fn(() => ({ kind: "started" as const }));
    const scheduler = createGapScoutScheduler({
      db,
      getRunner: () => ({ startManual } as unknown as BatchRunner),
    });
    scheduler.maybeIdleTick();
    expect(startManual).not.toHaveBeenCalled();
  });

  it("starts an album scout hunt when idle and nothing completed yet", async () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    writeSetting(db, "gap_scout_enabled", "on");
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, partial_mix_at, created_at, updated_at) VALUES (1, 'CAT', 'Scout', 'scout', 'Album', ?, ?, ?, ?, ?)",
    ).run(
      RELEASE_STATUS.downloaded,
      JSON.stringify([{ position: "A1", title: "One" }]),
      now,
      now,
      now,
    );

    const startManual = vi.fn(() => ({ kind: "started" as const }));
    const scheduler = createGapScoutScheduler({
      db,
      getRunner: () => ({ startManual } as unknown as BatchRunner),
    });
    scheduler.maybeIdleTick();
    expect(startManual).toHaveBeenCalledOnce();
    expect(startManual).toHaveBeenCalledWith(1, "Scout Album", expect.anything());
  });

  it("snapshot reports hunting when a backlog release is searching", async () => {
    const root = mkdtempSync(join(tmpdir(), "gap-scout-snap-"));
    const volumePaths = {
      downloadsDir: join(root, "dl"),
      libraryDir: join(root, "lib"),
      incompleteDir: join(root, "inc"),
    };
    mkdirSync(volumePaths.downloadsDir);
    mkdirSync(volumePaths.libraryDir);
    mkdirSync(volumePaths.incompleteDir);

    const db = new DatabaseSync(":memory:");
    createSchema(db);
    writeSetting(db, "gap_scout_enabled", "on");
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, partial_mix_at, created_at, updated_at) VALUES (1, 'CAT', 'Scout', 'scout', 'Album', ?, ?, ?, ?, ?)",
    ).run(
      RELEASE_STATUS.searching,
      JSON.stringify([{ position: "A1", title: "One" }]),
      now,
      now,
      now,
    );

    const snap = await gapScoutSnapshot(db, volumePaths);
    expect(snap.activity).toBe("hunting");
    expect(snap.huntingReleaseId).toBe(1);
    expect(snap.activityLabel).toBe("Scout — Album");
  });
});