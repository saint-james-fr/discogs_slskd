import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { emitChange } from "../live/events.ts";

const stripTrailingSlash = (path: string): string => path.replace(/\/$/, "");

// When the library root moves, every stored path under the old prefix is rewritten to the new one.
// Move the folders on disk first (same "Artist - Title" names), then point Settings at the new root — or
// change the folder in Settings first, then copy the tree over to match.
export const repointLibraryRoot = (db: DatabaseSync, fromDir: string, toDir: string): number => {
  const from = stripTrailingSlash(fromDir.trim());
  const to = stripTrailingSlash(toDir.trim());
  if (from === "" || to === "" || from === to) return 0;

  const prefix = `${from}/`;
  const prefixLen = from.length + 1;
  const touched = new Set<number>();

  withTransaction(db, () => {
    const releases = db
      .prepare(
        "SELECT release_id AS releaseId, library_path AS libraryPath FROM releases WHERE library_path IS NOT NULL AND library_path LIKE ?",
      )
      .all(`${prefix}%`) as { releaseId: number; libraryPath: string }[];
    for (const row of releases) {
      const next = `${to}/${row.libraryPath.slice(prefixLen)}`;
      db.prepare("UPDATE releases SET library_path = ? WHERE release_id = ?").run(next, row.releaseId);
      touched.add(row.releaseId);
    }

    const files = db
      .prepare("SELECT path, release_id AS releaseId FROM library_files WHERE path LIKE ?")
      .all(`${prefix}%`) as { path: string; releaseId: number }[];
    for (const row of files) {
      const next = `${to}/${row.path.slice(prefixLen)}`;
      db.prepare("UPDATE library_files SET path = ? WHERE path = ?").run(next, row.path);
      touched.add(row.releaseId);
    }

    // `id`, not `rowid`: node:sqlite does not surface a bare `rowid` in a result row, so selecting it yielded
    // undefined and the update below matched nothing — silently leaving every local_path on the old root.
    const downloads = db
      .prepare(
        "SELECT id, release_id AS releaseId, local_path AS localPath FROM downloads WHERE local_path IS NOT NULL AND local_path LIKE ?",
      )
      .all(`${prefix}%`) as { id: number; releaseId: number; localPath: string }[];
    for (const row of downloads) {
      const next = `${to}/${row.localPath.slice(prefixLen)}`;
      db.prepare("UPDATE downloads SET local_path = ? WHERE id = ?").run(next, row.id);
      touched.add(row.releaseId);
    }
  });

  for (const releaseId of touched) emitChange({ kind: "release", releaseId });
  return touched.size;
};
