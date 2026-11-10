import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema, RELEASE_STATUS } from "../src/db/schema.ts";
import { incompleteAlbumReleaseIds } from "../src/releases/incomplete-album.ts";
import { inboxCounts, listReleases } from "../src/releases/list-releases.ts";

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
    expect(page.items[0]?.next.kind).toBe("compare");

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
});
