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

    expect(repointLibraryRoot(db, from, to)).toBe(1);
    expect(
      db.prepare("SELECT library_path FROM releases WHERE release_id = 1").get() as { library_path: string },
    ).toMatchObject({ library_path: `${to}/Artist - Album` });
    expect(db.prepare("SELECT path FROM library_files").get() as { path: string }).toMatchObject({
      path: `${to}/Artist - Album/01.flac`,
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
