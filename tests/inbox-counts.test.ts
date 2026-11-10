import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import { FAILURE_REASON } from "../src/releases/failure-reason.ts";
import { inboxCounts, listReleasesNeedsLiveDownloads } from "../src/releases/list-releases.ts";
import { importCollection } from "../src/import/upsert-releases.ts";
const FIXTURE_PATH = new URL("./fixtures/collection.csv", import.meta.url);
const fixtureText = readFileSync(FIXTURE_PATH, "utf8");

describe("inboxCounts", () => {
  it("counts library mover failures in needsYou but not in handling", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
    const releaseId = (
      db.prepare("SELECT release_id FROM releases ORDER BY release_id LIMIT 1").get() as { release_id: number }
    ).release_id;
    db.prepare(
      "UPDATE releases SET status = ?, status_message = ?, failure_reason = ?, auto_retry_count = ? WHERE release_id = ?",
    ).run(RELEASE_STATUS.failed, "Could not move files to the library: denied", FAILURE_REASON.library_move, 0, releaseId);

    const counts = inboxCounts(db, new Set());
    expect(counts.library).toBe(1);
    expect(counts.handling).toBe(0);
    expect(counts.needsYou).toBe(1);

    db.close();
  });

  it("skips live download sidecars on library and failed-only list reads", () => {
    expect(listReleasesNeedsLiveDownloads({ lane: "library", limit: 50, offset: 0 })).toBe(false);
    expect(listReleasesNeedsLiveDownloads({ lane: "contested", limit: 50, offset: 0 })).toBe(false);
    expect(listReleasesNeedsLiveDownloads({ statuses: ["failed"], limit: 50, offset: 0 })).toBe(false);
    expect(listReleasesNeedsLiveDownloads({ status: "downloading", limit: 50, offset: 0 })).toBe(true);
  });
});
