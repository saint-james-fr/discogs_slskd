import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import { incompleteAlbumOptInCandidateIds, incompleteAlbumReleaseIds, incompleteAlbumTableIds } from "../src/releases/incomplete-album.ts";
import { gapReadinessOf } from "../src/releases/gap-readiness.ts";
import { inboxCounts, listIncompleteOptInCandidates, listReleases } from "../src/releases/list-releases.ts";

describe("incomplete album lane", () => {
  const now = "2026-11-10T12:00:00.000Z";

  it("lists a downloaded partial mix until the library covers the tracklist or dismiss", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, partial_mix_at, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?, ?)",
    ).run(
      RELEASE_STATUS.downloaded,
      JSON.stringify([
        { position: "1", title: "One" },
        { position: "2", title: "Two" },
      ]),
      now,
      now,
      now,
    );
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");
    expect(incompleteAlbumReleaseIds(db)).toEqual([1]);

    const page = listReleases(db, { lane: "incomplete_album", limit: 10, offset: 0 }, new Map());
    expect(page.total).toBe(1);
    expect(page.items[0]?.next.kind).toBe("review");
    expect(page.items[0]?.next.label).toBe("View missing");

    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (1, 'seed', 'q', 'completed', 1, ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO candidates (id, release_id, search_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, is_chosen, check_verdict, check_checked_files, check_suspect_files) VALUES (1, 1, 1, 'peer-a', '/x', 2, 1000, 'flac', 1, 'strong', 0, 'clean', 2, 0)",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension, bit_rate) VALUES (1, 1, '02 Two.flac', 500, 'flac', 1411)",
    ).run();
    expect(gapReadinessOf(db, 1)?.fullyReady).toBe(true);
    const readyPage = listReleases(db, { lane: "incomplete_album", limit: 10, offset: 0 }, new Map());
    expect(readyPage.items[0]?.next.headline).toBe("Ready to queue");
    expect(readyPage.items[0]?.next.tone).toBe("ok");

    db.prepare("UPDATE releases SET incomplete_album_dismissed_at = ? WHERE release_id = 1").run(now);
    expect(incompleteAlbumReleaseIds(db)).toEqual([]);

    db.prepare("UPDATE releases SET incomplete_album_dismissed_at = NULL WHERE release_id = 1").run();
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/02 Two.flac");
    expect(incompleteAlbumReleaseIds(db)).toEqual([]);
    expect(inboxCounts(db, new Set()).incomplete_album).toBe(0);
  });

  it("leaves the lane when library covers only the cherry-pick wanted set", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-11-10T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, partial_mix_at, partial_mix_wanted_positions, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?, ?, ?)",
    ).run(
      RELEASE_STATUS.downloaded,
      JSON.stringify([
        { position: "1", title: "One" },
        { position: "2", title: "Two" },
        { position: "3", title: "Three" },
      ]),
      now,
      JSON.stringify(["1", "2"]),
      now,
      now,
    );
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");
    expect(incompleteAlbumReleaseIds(db)).toEqual([1]);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/02 Two.flac");
    expect(incompleteAlbumReleaseIds(db)).toEqual([]);
  });

  it("never includes a folder-only download without partial_mix_at", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?)",
    ).run(RELEASE_STATUS.downloaded, JSON.stringify([{ position: "1", title: "One" }]), now, now);
    expect(incompleteAlbumReleaseIds(db)).toEqual([]);
  });

  it("offers a folder-only short album as an opt-in row, not a lane member", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, library_path, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, '/lib', ?, ?)",
    ).run(
      RELEASE_STATUS.downloaded,
      JSON.stringify([
        { position: "1", title: "One" },
        { position: "2", title: "Two" },
      ]),
      now,
      now,
    );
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

    expect(incompleteAlbumReleaseIds(db)).toEqual([]);
    const page = listIncompleteOptInCandidates(db, { limit: 10, offset: 0 });
    expect(page.total).toBe(1);
    expect(page.items[0]?.releaseId).toBe(1);
    expect(page.items[0]?.next.kind).toBe("open_folder");
    expect(page.items[0]?.next.detail).toBe("1 of 2 tracks");

    // One table: the lane itself lists the backlog row and the short it could add, and only the backlog one is
    // marked as backlog. The rail count stays backlog-only.
    const lane = listReleases(db, { lane: "incomplete_album", limit: 10, offset: 0 }, new Map());
    expect(lane.total).toBe(1);
    expect(lane.items[0]?.releaseId).toBe(1);
    expect(lane.items[0]?.incompleteBacklog).toBe(false);
    expect(lane.items[0]?.next.kind).toBe("review");
    expect(lane.items[0]?.next.label).toBe("Track gaps");
    expect(lane.items[0]?.next.headline).toBe("Short on disc");
    expect(lane.items[0]?.next.detail).toBe("1 of 2 tracks");
    expect(lane.incompleteBacklog?.size).toBe(0);
    expect(inboxCounts(db, new Set()).incomplete_album).toBe(0);
  });

  it("keeps a download that never reached its library folder out of the lane", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    // Marked downloaded, a tracklist, a fillable source, and no library folder: the download gave up or was filed
    // without its files. That is a download problem (Needs you / Handling), not an incomplete tracklist.
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?)",
    ).run(RELEASE_STATUS.downloaded, JSON.stringify([{ position: "1", title: "One" }]), now, now);
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (1, 'seed', 'q', 'completed', 1, ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO candidates (id, release_id, search_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, is_chosen, check_verdict, check_checked_files, check_suspect_files) VALUES (1, 1, 1, 'peer-a', '/x', 1, 500, 'flac', 1, 'strong', 0, 'clean', 1, 0)",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension, bit_rate) VALUES (1, 1, '01 One.flac', 500, 'flac', 1411)",
    ).run();

    expect(incompleteAlbumOptInCandidateIds(db)).toEqual([]);
    expect(incompleteAlbumTableIds(db)).toEqual([]);
    expect(listReleases(db, { lane: "incomplete_album", limit: 10, offset: 0 }, new Map()).total).toBe(0);
  });
});
