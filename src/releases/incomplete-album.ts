import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS } from "../db/schema.ts";
import { libraryCoversTracklist } from "../library/album-coverage.ts";

// Downloaded releases the user started as a partial mix and have not finished or dismissed.
export const incompleteAlbumReleaseIds = (db: DatabaseSync): number[] => {
  const rows = db
    .prepare(
      `SELECT release_id FROM releases
       WHERE in_collection = 1
         AND status = ?
         AND partial_mix_at IS NOT NULL
         AND incomplete_album_dismissed_at IS NULL
         AND tracklist IS NOT NULL
       ORDER BY release_id`,
    )
    .all(RELEASE_STATUS.downloaded) as { release_id: number }[];

  return rows
    .filter((row) => !libraryCoversTracklist(db, row.release_id))
    .map((row) => row.release_id);
};

export const syncIncompleteAlbumLane = (db: DatabaseSync, releaseId: number): void => {
  const row = db
    .prepare(
      "SELECT partial_mix_at, incomplete_album_dismissed_at FROM releases WHERE release_id = ?",
    )
    .get(releaseId) as { partial_mix_at: string | null; incomplete_album_dismissed_at: string | null } | undefined;
  if (row === undefined || row.partial_mix_at === null || row.incomplete_album_dismissed_at !== null) return;
  if (libraryCoversTracklist(db, releaseId)) {
    db.prepare(
      "UPDATE releases SET partial_mix_at = NULL, partial_mix_wanted_positions = NULL, updated_at = ? WHERE release_id = ?",
    ).run(
      new Date().toISOString(),
      releaseId,
    );
  }
};
