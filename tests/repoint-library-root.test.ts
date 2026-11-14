import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { repointLibraryRoot } from "../src/library/repoint-root.ts";
import { saveRuntimeSettings } from "../src/settings/runtime-settings.ts";

describe("repointLibraryRoot", () => {
  it("rewrites release, library file, and download paths under the old root", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const from = "/old/library";
    const to = "/new/library";
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, library_path, status, created_at, updated_at)
       VALUES (1, 'x', 'a', 'a', 't', ?, 'downloaded', '2026-01-01', '2026-01-01')`,
    ).run(`${from}/Artist - Album`);
    db.prepare("INSERT INTO library_files (path, release_id) VALUES (?, 1)").run(`${from}/Artist - Album/01.flac`);
    // A completed download's local_path must move too: it is what coverage and re-file both read.
    db.prepare(
      "INSERT INTO searches (id, release_id, slskd_search_id, query, state, started_at, finished_at) VALUES (1, 1, 's', 'q', 'completed', '2026-01-01', '2026-01-01')",
    ).run();
    db.prepare(
      "INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength) VALUES (1, 1, 1, 'peer', 'd', 1, 10, 'flac', 1, 'album')",
    ).run();
    db.prepare(
      "INSERT INTO candidate_files (id, candidate_id, remote_filename, size, extension) VALUES (1, 1, 'dir/01.flac', 10, 'flac')",
    ).run();
    db.prepare(
      "INSERT INTO downloads (id, release_id, candidate_file_id, state, local_path, updated_at) VALUES (1, 1, 1, 'completed', ?, '2026-01-01')",
    ).run(`${from}/Artist - Album/01.flac`);

    expect(repointLibraryRoot(db, from, to)).toBe(1);
    expect(
      db.prepare("SELECT library_path FROM releases WHERE release_id = 1").get() as { library_path: string },
    ).toMatchObject({ library_path: `${to}/Artist - Album` });
    expect(db.prepare("SELECT path FROM library_files").get() as { path: string }).toMatchObject({
      path: `${to}/Artist - Album/01.flac`,
    });
    // The regression: a bare `rowid` is not returned by node:sqlite, so this row kept its old path and nothing
    // said so. Asserting it is the only thing that catches that.
    expect(db.prepare("SELECT local_path FROM downloads WHERE id = 1").get() as { local_path: string }).toMatchObject({
      local_path: `${to}/Artist - Album/01.flac`,
    });
    db.close();
  });

  it("runs when the library folder setting changes", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, library_path, status, created_at, updated_at)
       VALUES (2, 'y', 'b', 'b', 'u', '/v1/x', 'downloaded', '2026-01-01', '2026-01-01')`,
    ).run();
    saveRuntimeSettings(db, { libraryDir: "/v1" });
    saveRuntimeSettings(db, { libraryDir: "/v2" });
    expect(
      db.prepare("SELECT library_path FROM releases WHERE release_id = 2").get() as { library_path: string },
    ).toMatchObject({ library_path: "/v2/x" });
    db.close();
  });
});
