import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import { FAILURE_REASON } from "../src/releases/failure-reason.ts";
import { INBOX_LANES, isInboxLane, isRetryableInboxLane } from "../src/releases/inbox-lanes.ts";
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

  it("lists searched-no-match as a backlog lane, outside the needsYou badge", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    importCollection(db, { filename: "collection.csv", text: fixtureText, importedAt: "2026-10-20T20:00:00.000Z" });
    const before = inboxCounts(db, new Set());
    expect(before.searched_no_match).toBe(0);

    db.prepare("UPDATE releases SET status = ?").run(RELEASE_STATUS.no_good_match);
    const after = inboxCounts(db, new Set());

    // The lane is visible, so these records stop being unreachable from the UI…
    expect(after.searched_no_match).toBeGreaterThan(0);
    // …but a backlog of settled records must not inflate the "needs a decision" badge.
    expect(after.needsYou).toBe(before.needsYou);
    db.close();
  });

  it("puts a no_good_match release in exactly that lane and no other", () => {
    const input = {
      status: RELEASE_STATUS.no_good_match,
      allCandidatesBelowFloor: false,
      hasContestedCandidates: false,
      hasIncompleteAlbum: false,
      failureKind: null,
      failureReason: null,
      autoRetryCount: 0,
    };
    const members = INBOX_LANES.filter((lane) => isInboxLane(lane, 5, input));
    expect(members).toEqual(["searched_no_match"]);
  });

  it("lets the whole searched-no-match lane be hunted again", () => {
    expect(isRetryableInboxLane("searched_no_match")).toBe(true);
  });
});
