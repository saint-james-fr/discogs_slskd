import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import {
  albumTrackCoverage,
  albumTrackCoverageFor,
  libraryCoversTracklist,
  releasesWithFillableGap,
} from "../src/library/album-coverage.ts";

describe("albumTrackCoverage", () => {
  it("returns null when there is no tracklist", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-11-10T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', 'downloaded', ?, ?)",
    ).run(now, now);
    expect(albumTrackCoverage(db, 1)).toBeNull();
  });

  it("counts how many tracklist entries match library files", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-11-10T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', 'downloaded', ?, ?, ?)",
    ).run(
      JSON.stringify([
        { position: "1", title: "One" },
        { position: "2", title: "Two" },
      ]),
      now,
      now,
    );
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");
    expect(albumTrackCoverage(db, 1)).toEqual({ covered: 1, total: 2, wantedCovered: 1, wantedTotal: 2 });
    expect(libraryCoversTracklist(db, 1)).toBe(false);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/02 Two.flac");
    expect(libraryCoversTracklist(db, 1)).toBe(true);
  });

  it("uses cherry wanted positions as the lane's denominator", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-11-10T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, partial_mix_wanted_positions, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', 'downloaded', ?, ?, ?, ?)",
    ).run(
      JSON.stringify([
        { position: "1", title: "One" },
        { position: "2", title: "Two" },
        { position: "3", title: "Three" },
      ]),
      JSON.stringify(["1", "2"]),
      now,
      now,
    );
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");
    // The album's own length stays the row's denominator: a cherry-picked 2 of 3 is short of the album.
    expect(albumTrackCoverage(db, 1)).toEqual({ covered: 1, total: 3, wantedCovered: 1, wantedTotal: 2 });
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/02 Two.flac");
    // The lane asks only about what was asked for, so it is satisfied once the picks are on disk.
    expect(libraryCoversTracklist(db, 1)).toBe(true);
  });

  it("returns the same numbers from the batched read as from the single one", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-11-10T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', 'downloaded', ?, ?, ?)",
    ).run(
      JSON.stringify([
        { position: "1", title: "One" },
        { position: "2", title: "Two" },
      ]),
      now,
      now,
    );
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/01 One.flac");
    expect(albumTrackCoverageFor(db, [1]).get(1)).toEqual(albumTrackCoverage(db, 1));
  });
});

describe("releasesWithFillableGap", () => {
  const seed = (db: DatabaseSync, libraryPaths: readonly string[]): void => {
    const now = "2026-11-10T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (1, 'CAT', 'A', 'a', 'B', 'downloaded', ?, ?, ?)",
    ).run(
      JSON.stringify([
        { position: "1", title: "One" },
        { position: "2", title: "Two" },
      ]),
      now,
      now,
    );
    db.prepare(
      "INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at) VALUES (1, 1, 's', 'q', 'completed', ?)",
    ).run(now);
    db.prepare(
      "INSERT INTO candidates (id, release_id, search_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength) VALUES (1, 1, 1, 'peer', '/dir', 2, 2, 'flac', 1, 'exact')",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension) VALUES (1, 1, '/d/01 One.flac', 1, 'flac')",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension) VALUES (2, 1, '/d/02 Two.flac', 1, 'flac')",
    ).run();
    for (const path of libraryPaths) {
      db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run(path);
    }
  };

  it("is true while a source holds a track the library lacks", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seed(db, ["/lib/01 One.flac"]);
    expect(releasesWithFillableGap(db, [1]).has(1)).toBe(true);
  });

  it("is false once the library already has every file that source holds", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seed(db, ["/lib/01 One.flac", "/lib/02 Two.flac"]);
    expect(releasesWithFillableGap(db, [1]).has(1)).toBe(false);
  });
});
