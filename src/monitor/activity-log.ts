import type { DatabaseSync } from "node:sqlite";

import { emitChange } from "../live/events.ts";

export type ActivityLevel = "info" | "warn" | "error";
export type ActivityScope = "search" | "download" | "library";

export type ActivityEntry = {
  id: number;
  at: string;
  level: ActivityLevel;
  scope: ActivityScope;
  releaseId: number | null;
  // "Artist — Title" of the release, or null for entries about the whole queue.
  releaseLabel: string | null;
  message: string;
};

export type NewActivity = {
  level: ActivityLevel;
  scope: ActivityScope;
  releaseId: number | null;
  message: string;
};

// Older entries are dropped so the table stays small. The Monitor only shows recent ones.
const KEEP_ENTRIES = 5000;

export const logActivity = (db: DatabaseSync, entry: NewActivity): void => {
  const inserted = db
    .prepare("INSERT INTO activity_log (created_at, level, scope, release_id, message) VALUES (?, ?, ?, ?, ?)")
    .run(new Date().toISOString(), entry.level, entry.scope, entry.releaseId, entry.message);
  db.prepare("DELETE FROM activity_log WHERE id <= (SELECT MAX(id) FROM activity_log) - ?").run(KEEP_ENTRIES);
  emitChange({ kind: "activity", activityId: Number(inserted.lastInsertRowid), releaseId: entry.releaseId });
};

// Newest first.
export const recentActivity = (db: DatabaseSync, limit: number): ActivityEntry[] =>
  db
    .prepare(
      `SELECT a.id, a.created_at AS at, a.level, a.scope, a.release_id AS releaseId, a.message,
              CASE WHEN r.release_id IS NULL THEN NULL ELSE r.artist || ' — ' || r.title END AS releaseLabel
       FROM activity_log a
       LEFT JOIN releases r ON r.release_id = a.release_id
       ORDER BY a.id DESC
       LIMIT ?`,
    )
    .all(limit) as ActivityEntry[];

// One line, by id. The live event carries only the id, so this is what a tab reads to find out what it said.
export const readActivityEntry = (db: DatabaseSync, id: number): ActivityEntry | null => {
  const row = db
    .prepare(
      `SELECT a.id, a.created_at AS at, a.level, a.scope, a.release_id AS releaseId, a.message,
              CASE WHEN r.release_id IS NULL THEN NULL ELSE r.artist || ' — ' || r.title END AS releaseLabel
       FROM activity_log a
       LEFT JOIN releases r ON r.release_id = a.release_id
       WHERE a.id = ?`,
    )
    .get(id) as ActivityEntry | undefined;
  return row ?? null;
};
