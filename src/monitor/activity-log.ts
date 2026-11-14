import type { DatabaseSync } from "node:sqlite";

import { emitChange } from "../live/events.ts";

export type ActivityLevel = "info" | "warn" | "error";
// "system" is for failures that belong to the app rather than to one release: a crashed poll loop, a failed Discogs
// sync, a refused migration. Without it those were console.error calls that reached nobody.
export type ActivityScope = "search" | "download" | "library" | "system";

export type ActivityEntry = {
  id: number;
  at: string;
  level: ActivityLevel;
  scope: ActivityScope;
  releaseId: number | null;
  // "Artist — Title" of the release, or null for entries about the whole queue.
  releaseLabel: string | null;
  message: string;
  detail?: string | null;
};

export type NewActivity = {
  level: ActivityLevel;
  scope: ActivityScope;
  releaseId: number | null;
  message: string;
  // A stack trace or extra context. Kept short so one bad error cannot bloat the table.
  detail?: string | null;
};

// Two bounds, because either can be the wrong one alone: a count cap loses a quiet day's history to a loud hour,
// and a time cap lets a burst grow the table without limit while it lasts.
const KEEP_ENTRIES = 5000;
const KEEP_DAYS = 7;
const MAX_DETAIL_CHARS = 2_000;

export const activityRetention = { keepEntries: KEEP_ENTRIES, keepDays: KEEP_DAYS } as const;

// A stack from Electron or node:sqlite can run to tens of kilobytes. The first lines are the useful ones.
const truncateDetail = (detail: string): string =>
  detail.length <= MAX_DETAIL_CHARS ? detail : `${detail.slice(0, MAX_DETAIL_CHARS)}… (truncated)`;

export const logActivity = (db: DatabaseSync, entry: NewActivity): void => {
  const inserted = db
    .prepare("INSERT INTO activity_log (created_at, level, scope, release_id, message, detail) VALUES (?, ?, ?, ?, ?, ?)")
    .run(
      new Date().toISOString(),
      entry.level,
      entry.scope,
      entry.releaseId,
      entry.message,
      entry.detail === undefined || entry.detail === null ? null : truncateDetail(entry.detail),
    );
  // Both bounds, so neither a quiet week nor a loud hour can make the other meaningless.
  db.prepare("DELETE FROM activity_log WHERE id <= (SELECT MAX(id) FROM activity_log) - ?").run(KEEP_ENTRIES);
  db.prepare("DELETE FROM activity_log WHERE created_at < ?").run(
    new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString(),
  );
  emitChange({ kind: "activity", activityId: Number(inserted.lastInsertRowid), releaseId: entry.releaseId });
};

// Errors used to be `console.error(...)`, which a Finder-launched app sends to launchd and nobody can read. This
// writes them where they can be queried, and mirrors to the console so a terminal-launched dev still sees them.
//
// The `seen` guard matters: a poll loop that fails every three seconds would otherwise write a row every three
// seconds, turning a transient fault into a permanent write load. One row per distinct message per window.
const dedupeWindowMs = 60_000;
const seen = new Map<string, number>();

export type ReportErrorOptions = {
  scope: ActivityScope;
  message: string;
  error?: unknown;
  releaseId?: number | null;
  // Injected in tests so the dedupe window can be advanced without waiting.
  nowMs?: number;
};

// Only for tests: forget what has been reported.
export const resetErrorDedupeForTests = (): void => {
  seen.clear();
};

const detailOf = (error: unknown): string | null => {
  if (error === undefined) return null;
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
  return String(error);
};

// Returns true when the line was written, false when it was suppressed as a repeat.
export const reportError = (db: DatabaseSync, options: ReportErrorOptions): boolean => {
  const nowMs = options.nowMs ?? Date.now();
  const key = `${options.scope}:${options.message}`;
  const previous = seen.get(key);
  if (previous !== undefined && nowMs - previous < dedupeWindowMs) return false;
  seen.set(key, nowMs);
  // A Map that never empties would grow for the process lifetime; the window makes old keys useless anyway.
  if (seen.size > 200) {
    for (const [existing, at] of seen) {
      if (nowMs - at >= dedupeWindowMs) seen.delete(existing);
    }
  }

  const error = options.error;
  const detail = detailOf(error);
  console.error(options.message, error);
  try {
    logActivity(db, {
      level: "error",
      scope: options.scope,
      releaseId: options.releaseId ?? null,
      message: error instanceof Error ? `${options.message}: ${error.message}` : options.message,
      detail,
    });
  } catch {
    // The store itself failed. The console line above is all that is left, and a logger must never throw.
  }
  return true;
};

// Newest first.
export const recentActivity = (db: DatabaseSync, limit: number, withDetail = false): ActivityEntry[] =>
  db
    .prepare(
      `SELECT a.id, a.created_at AS at, a.level, a.scope, a.release_id AS releaseId, a.message${
        withDetail ? ", a.detail" : ""
      },
              CASE WHEN r.release_id IS NULL THEN NULL ELSE r.artist || ' — ' || r.title END AS releaseLabel
       FROM activity_log a
       LEFT JOIN releases r ON r.release_id = a.release_id
       ORDER BY a.id DESC
       LIMIT ?`,
    )
    .all(limit) as ActivityEntry[];

export const countActivityLog = (db: DatabaseSync): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM activity_log").get() as { n: number }).n;

export const countErrorsSince = (db: DatabaseSync, sinceIso: string): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE level = 'error' AND created_at >= ?").get(sinceIso) as { n: number }).n;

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

// Errors recorded since a point in time, newest first. What the Doctor reads.
export type RecentError = {
  id: number;
  at: string;
  scope: ActivityScope;
  releaseId: number | null;
  message: string;
  detail: string | null;
};

export const recentErrors = (db: DatabaseSync, sinceIso: string, limit = 50): RecentError[] =>
  db
    .prepare(
      `SELECT id, created_at AS at, scope, release_id AS releaseId, message, detail
       FROM activity_log
       WHERE level = 'error' AND created_at >= ?
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(sinceIso, limit) as RecentError[];
