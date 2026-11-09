import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { recoverStuckSearches } from "../src/batches/recover-stuck-searches.ts";
import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";

describe("recoverStuckSearches", () => {
  it("marks orphaned search queues as failed and resets searching rows", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const insert = db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, in_collection, created_at, updated_at)
       VALUES (?, 'X', ?, ?, ?, ?, 1, '2026-01-01', '2026-01-01')`,
    );
    insert.run(1, "A", "a", "B", RELEASE_STATUS.searching);
    insert.run(2, "C", "c", "D", RELEASE_STATUS.search_queued);

    const result = recoverStuckSearches(db, "The search was stuck. Try again.");

    expect(result.resetSearching).toBe(1);
    expect(result.markedFailed).toBe(2);
    const states = db
      .prepare("SELECT release_id, status FROM releases ORDER BY release_id")
      .all() as { release_id: number; status: string }[];
    expect(states.every((row) => row.status === RELEASE_STATUS.failed)).toBe(true);
  });
});
