import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { DOWNLOAD_STATE, RELEASE_STATUS } from "../src/db/schema.ts";
import { createSchema } from "../src/db/schema.ts";
import { FAILURE_REASON } from "../src/releases/failure-reason.ts";
import { inboxCounts, listReleases } from "../src/releases/list-releases.ts";
import { getReleaseDetail } from "../src/releases/release-detail.ts";

describe("recovering after a failed source pick", () => {
  const seedContested = (db: DatabaseSync): void => {
    const now = "2026-11-07T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at) VALUES (1, 'CAT', 'Artist', 'artist', 'Album', ?, ?, ?)",
    ).run(RELEASE_STATUS.candidates_found, now, now);
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at) VALUES (1, 'x', 'artist album', 'completed', 2, ?)",
    ).run(now);
    for (const [index, candidate] of [
      { tier: "flac", files: 1 },
      { tier: "mp3_320", files: 8 },
    ].entries()) {
      db.prepare(
        `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
         VALUES (1, 1, ?, ?, ?, 1000, ?, 1, 'strict', 'clean')`,
      ).run(`peer-${index}`, `Music\\\\${index}`, candidate.files, candidate.tier);
    }
    const candidateId = (
      db.prepare("SELECT id FROM candidates WHERE release_id = 1 ORDER BY id LIMIT 1").get() as { id: number }
    ).id;
    db.prepare(
      "INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (?, 'Music\\\\0\\\\01 One.flac', 1000, 'flac')",
    ).run(candidateId);
    const fileId = (db.prepare("SELECT id FROM candidate_files").get() as { id: number }).id;
    db.prepare(
      "INSERT INTO downloads (release_id, candidate_file_id, state, updated_at) VALUES (1, ?, ?, ?)",
    ).run(fileId, DOWNLOAD_STATE.failed, now);
  };

  it("keeps a contested release in the contested lane after a download error", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    seedContested(db);
    db.prepare(
      "UPDATE releases SET status = ?, status_message = ?, failure_reason = ? WHERE release_id = 1",
    ).run(RELEASE_STATUS.failed, "1 of 3 tracks did not arrive", FAILURE_REASON.other_download);

    const contested = listReleases(db, { lane: "contested", limit: 50, offset: 0 }, new Map());
    expect(contested.items.map((row) => row.releaseId)).toEqual([1]);
    expect(contested.items[0]?.hasContestedCandidates).toBe(true);
    expect(contested.items[0]?.next.kind).toBe("compare");
    expect(contested.items[0]?.next.label).toBe("Compare");

    const counts = inboxCounts(db, new Set());
    expect(counts.contested).toBe(1);
    db.close();
  });

  it("flags contested on failed rows in the handling lane list", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    seedContested(db);
    db.prepare(
      "UPDATE releases SET status = ?, status_message = ?, failure_reason = ?, auto_retry_count = 0 WHERE release_id = 1",
    ).run(RELEASE_STATUS.failed, "peer closed", FAILURE_REASON.other_download);

    const handling = listReleases(db, { lane: "handling", limit: 50, offset: 0 }, new Map());
    expect(handling.items).toHaveLength(1);
    expect(handling.items[0]?.hasContestedCandidates).toBe(true);
    expect(handling.items[0]?.next.kind).toBe("compare");
    db.close();
  });

  it("release detail flags contested sources from the latest hunt", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    createSchema(db);
    seedContested(db);
    db.prepare("UPDATE releases SET status = ? WHERE release_id = 1").run(RELEASE_STATUS.failed);
    const detail = getReleaseDetail(db, 1, new Map());
    expect(detail?.hasContestedCandidates).toBe(true);
    db.close();
  });
});
