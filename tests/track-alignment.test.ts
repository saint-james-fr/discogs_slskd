import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema, DOWNLOAD_STATE, RELEASE_STATUS } from "../src/db/schema.ts";
import { releaseTrackSpineOf } from "../src/releases/track-alignment.ts";

const now = "2026-01-01T00:00:00.000Z";

describe("releaseTrackSpineOf", () => {
  it("lists acquisition gaps against the tracklist", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const tracklist = JSON.stringify([
      { position: "A1", title: "One" },
      { position: "A2", title: "Two" },
      ]);
    db.prepare(
    "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?)",
    ).run(RELEASE_STATUS.downloaded, tracklist, now, now);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");

    const spine = releaseTrackSpineOf(db, 1, [], []);
    expect(spine.rows).toHaveLength(2);
    expect(spine.rows[0]?.kind).toBe("stale_index");
    expect(spine.rows[1]?.kind).toBe("acquisition_gap");
    expect(spine.canOptIn).toBe(true);
  });

  it("keeps a covered track on disc even when the wanted set names only the gaps", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const tracklist = JSON.stringify([
      { position: "1", title: "One" },
      { position: "2", title: "Two" },
      { position: "3", title: "Three" },
    ]);
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, partial_mix_at, partial_mix_wanted_positions, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?, ?, ?)",
    ).run(RELEASE_STATUS.candidates_found, tracklist, now, JSON.stringify(["2"]), now, now);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");

    const spine = releaseTrackSpineOf(db, 1, [], []);
    expect(spine.rows.map((row) => row.kind)).toEqual(["stale_index", "acquisition_gap", "skipped"]);
  });

  it("matches a download to a gap by file basename when the candidate path is a full Soulseek path", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const tracklist = JSON.stringify([
      { position: "A1", title: "One" },
      { position: "A2", title: "Two" },
    ]);
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', ?, ?, ?, ?)",
    ).run(RELEASE_STATUS.downloading, tracklist, now, now);
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at, finished_at) VALUES (1, 'seed', 'q', 'completed', 1, ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO candidates (id, release_id, search_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, is_chosen, check_verdict, check_checked_files, check_suspect_files) VALUES (1, 1, 1, 'peer-a', '/x', 2, 1000, 'flac', 1, 'strong', 0, 'clean', 2, 0)",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension, bit_rate) VALUES (1, 1, ?, 500, 'flac', 1411), (2, 1, '01 One.flac', 500, 'flac', 1411)",
    ).run("@@peer\\folder\\02 Two.flac");

    const candidates = [
      {
        username: "peer-a",
        missingFileIds: [1],
        files: [
          { id: 1, remoteFilename: "@@peer\\folder\\02 Two.flac" },
          { id: 2, remoteFilename: "01 One.flac" },
        ],
      },
    ];
    const downloads = [
      { state: DOWNLOAD_STATE.completed, peerUsername: "peer-a", name: "02 Two.flac" },
    ] as const;

    const spine = releaseTrackSpineOf(db, 1, candidates, downloads);
    const gap = spine.rows.find((row) => row.position === "A2");
    expect(gap?.kind).toBe("acquisition_gap");
    expect(gap?.downloadState).toBe("completed");
  });
});
