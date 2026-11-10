import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { albumTrackCoverage, libraryCoversTracklist } from "../src/library/album-coverage.ts";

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
    expect(albumTrackCoverage(db, 1)).toEqual({ covered: 1, total: 2 });
    expect(libraryCoversTracklist(db, 1)).toBe(false);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/02 Two.flac");
    expect(libraryCoversTracklist(db, 1)).toBe(true);
  });

  it("uses cherry wanted positions as the coverage denominator", () => {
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
    expect(albumTrackCoverage(db, 1)).toEqual({ covered: 1, total: 2 });
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run("/lib/02 Two.flac");
    expect(libraryCoversTracklist(db, 1)).toBe(true);
  });
});
