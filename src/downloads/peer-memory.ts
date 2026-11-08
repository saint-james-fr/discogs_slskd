import type { DatabaseSync } from "node:sqlite";

// ponytail: first guesses. Check them against the activity log after a week of use.
// A peer with this many queue expiries inside the window ranks after the other peers.
export const DEMOTE_AFTER_EXPIRIES = 2;
export const PEER_MEMORY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export const recordQueueExpiry = (
  db: DatabaseSync,
  input: { username: string; releaseId: number; downloadId: number; now: Date },
): void => {
  // One row per download: a stuck queue poll must not stack expiries against the same file.
  db.prepare(
    "INSERT OR IGNORE INTO peer_queue_expiries (username, release_id, download_id, expired_at) VALUES (?, ?, ?, ?)",
  ).run(input.username, input.releaseId, input.downloadId, input.now.toISOString());
};

// Expiries inside the window, counted per peer. A peer with none is absent from the map.
export const recentQueueExpiries = (db: DatabaseSync, now: Date): Map<string, number> => {
  const since = new Date(now.getTime() - PEER_MEMORY_WINDOW_MS).toISOString();
  const rows = db
    .prepare("SELECT username, COUNT(*) AS expiries FROM peer_queue_expiries WHERE expired_at >= ? GROUP BY username")
    .all(since) as { username: string; expiries: number }[];
  return new Map(rows.map((row) => [row.username, row.expiries]));
};

export const isDemoted = (expiries: Map<string, number>, username: string): boolean =>
  (expiries.get(username) ?? 0) >= DEMOTE_AFTER_EXPIRIES;
