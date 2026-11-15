import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import {
  applyIncompleteGapPolicy,
  sweepIncompleteGapAutoQueue,
} from "../src/gap-incomplete/gap-incomplete-policy.ts";
import { writeSetting } from "../src/settings/store.ts";

const now = "2026-01-01T00:00:00.000Z";

const tempVolumePaths = () => {
  const root = mkdtempSync(join(tmpdir(), "gap-policy-"));
  const downloadsDir = join(root, "dl");
  const libraryDir = join(root, "lib");
  const incompleteDir = join(root, "inc");
  mkdirSync(downloadsDir);
  mkdirSync(libraryDir);
  mkdirSync(incompleteDir);
  return { downloadsDir, libraryDir, incompleteDir };
};

describe("applyIncompleteGapPolicy", () => {
  it("auto-queues above-floor picks when fully ready", async () => {
    const volumePaths = tempVolumePaths();
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    writeSetting(db, "gap_auto_queue_when_ready", "on");
    const tracklist = JSON.stringify([
      { position: "A1", title: "One" },
      { position: "A2", title: "Two" },
    ]);
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, partial_mix_at, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?, ?)",
    ).run(RELEASE_STATUS.downloaded, tracklist, now, now, now);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (1, 'seed', 'q', 'completed', 1, ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO candidates (id, release_id, search_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, is_chosen, check_verdict, check_checked_files, check_suspect_files) VALUES (1, 1, 1, 'peer-a', '/x', 2, 1000, 'flac', 1, 'strong', 0, 'clean', 2, 0)",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension, bit_rate) VALUES (1, 1, '02 Two.flac', 500, 'flac', 1411), (2, 1, '01 One.flac', 500, 'flac', 1411)",
    ).run();

    const queueGap = vi.fn(async () => ({ kind: "queued" }));
    await applyIncompleteGapPolicy({ db, queueGap, volumePaths }, 1);
    expect(queueGap).toHaveBeenCalledOnce();
    expect(queueGap).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        picks: [expect.objectContaining({ position: "A2" })],
      }),
    );

    queueGap.mockClear();
    db.prepare("UPDATE releases SET status = ? WHERE release_id = 1").run(RELEASE_STATUS.queued);
    await applyIncompleteGapPolicy({ db, queueGap, volumePaths }, 1);
    expect(queueGap).not.toHaveBeenCalled();
  });

  it("sweep queues every fully-ready backlog release", async () => {
    const volumePaths = tempVolumePaths();
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    writeSetting(db, "gap_auto_queue_when_ready", "on");
    const tracklist = JSON.stringify([
      { position: "A1", title: "One" },
      { position: "A2", title: "Two" },
    ]);
    const seedBacklogRelease = (releaseId: number): void => {
      db.prepare(
        "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, partial_mix_at, created_at, updated_at) VALUES (?, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?, ?)",
      ).run(releaseId, RELEASE_STATUS.downloaded, tracklist, now, now, now);
      db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, ?)").run(`/lib/${releaseId}-one.flac`, releaseId);
      db.prepare(
        "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (?, 'seed', 'q', 'completed', 1, ?, ?)",
      ).run(releaseId, now, now);
      db.prepare(
        "INSERT INTO candidates (id, release_id, search_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, is_chosen, check_verdict, check_checked_files, check_suspect_files) VALUES (?, ?, ?, 'peer-a', '/x', 2, 1000, 'flac', 1, 'strong', 0, 'clean', 2, 0)",
      ).run(releaseId, releaseId, releaseId);
      db.prepare(
        "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension, bit_rate) VALUES (?, ?, '02 Two.flac', 500, 'flac', 1411)",
      ).run(releaseId * 10, releaseId);
    };
    seedBacklogRelease(1);
    seedBacklogRelease(2);

    const queueGap = vi.fn(async () => ({ kind: "queued" }));
    await sweepIncompleteGapAutoQueue({ db, queueGap, volumePaths });
    expect(queueGap).toHaveBeenCalledTimes(2);
  });
});