import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";

import { RELEASE_STATUS } from "../src/db/schema.ts";
import {
  autoHuntCounts,
  huntStatusesForAuto,
  releaseMatchesFilter,
  releaseMatchesScope,
  selectIdsForHuntStatuses,
} from "../src/auto-hunt/eligibility.ts";
import { createSchema } from "../src/db/schema.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
import { readFileSync } from "node:fs";

const fixtureText = readFileSync(new URL("./fixtures/collection.csv", import.meta.url), "utf8");

describe("auto hunt eligibility", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
  });

  it("defaults hunt statuses to releases auto has never searched", () => {
    expect(huntStatusesForAuto({})).toEqual([RELEASE_STATUS.not_searched]);
  });

  it("does not re-queue a release its own hunt just settled", () => {
    const row = db
      .prepare("SELECT release_id FROM releases WHERE status = 'not_searched' LIMIT 1")
      .get() as { release_id: number };
    const queuedBefore = selectIdsForHuntStatuses(db, {}, 50_000).ids;
    expect(queuedBefore).toContain(row.release_id);
    db.prepare("UPDATE releases SET status = 'no_good_match' WHERE release_id = ?").run(row.release_id);
    const queuedAfter = selectIdsForHuntStatuses(db, {}, 50_000).ids;
    expect(queuedAfter).not.toContain(row.release_id);
  });

  it("autoHuntCounts needSearch matches COUNT without loading every release id", () => {
    const fromCount = autoHuntCounts(db, {}).needSearch;
    const fromSelect = selectIdsForHuntStatuses(db, {}, 50_000).total;
    expect(fromCount).toBe(fromSelect);
    expect(fromCount).toBeGreaterThan(0);
  });

  it("scope match ignores status so a finished hunt can still auto-download", () => {
    const row = db
      .prepare("SELECT release_id FROM releases WHERE status = 'not_searched' LIMIT 1")
      .get() as { release_id: number };
    const filter = { status: RELEASE_STATUS.not_searched, genres: ["Electronic"] as string[] };
    db.prepare("UPDATE releases SET status = 'candidates_found', genres = ? WHERE release_id = ?").run(
      JSON.stringify(["Electronic"]),
      row.release_id,
    );
    expect(releaseMatchesFilter(db, row.release_id, filter)).toBe(false);
    expect(releaseMatchesScope(db, row.release_id, filter)).toBe(true);
  });
});
