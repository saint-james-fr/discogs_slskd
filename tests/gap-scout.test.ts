import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

import type { BatchRunner } from "../src/batches/batch-runner.ts";
import { createGapScoutScheduler } from "../src/gap-scout/scheduler.ts";
import { SEARCH_IDLE_LOW_WATERMARK } from "../src/search/search-idle.ts";
import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import { writeSetting } from "../src/settings/store.ts";

const now = "2026-01-01T00:00:00.000Z";

describe("gap scout scheduler", () => {
  it("does not start a hunt when the search queue is at the low watermark", () => {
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

  it("starts an album scout hunt when idle and nothing completed yet", () => {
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
});