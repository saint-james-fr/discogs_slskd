import type { DatabaseSync } from "node:sqlite";

import { logActivity } from "../monitor/activity-log.ts";
import { IS_DOWNLOAD_ERROR_SQL } from "../releases/failure-kind.ts";
import { FAILURE_REASON } from "../releases/failure-reason.ts";
import {
  loadAutoRetrySettings,
  MAX_AUTO_RETRY_BACKOFF_MINUTES,
  type AutoRetrySettings,
} from "../settings/auto-retry-settings.ts";
import { sleep } from "./sleep.ts";

// Releases retried per tick. The poll runs every few seconds, so a backlog drains over a few ticks instead of at once.
const AUTO_RETRY_PER_TICK = 5;
// Same spacing as a bulk retry, so slskd is not asked to enqueue everything at the same moment.
const AUTO_RETRY_PACE_MS = 1_000;
const exhaustedCount = (settings: AutoRetrySettings): number => settings.maxAttempts + 1;

type FailedRow = {
  release_id: number;
  updated_at: string;
  auto_retried_at: string | null;
  auto_retry_count: number;
};

// The wait before attempt number `count` (0 before the first). Doubles per attempt, capped.
export const autoRetryDelayMs = (settings: AutoRetrySettings, count: number): number =>
  Math.min(settings.minutes * 2 ** count, MAX_AUTO_RETRY_BACKOFF_MINUTES) * 60_000;

// A release is due when a full delay has passed since the later of its last failure and its last attempt.
// A failure restarts the wait but keeps the count: a file that fails again right after an attempt is the same
// dead peer, so the wait keeps growing and the cap still counts it.
const isDue = (row: FailedRow, settings: AutoRetrySettings, now: number): boolean => {
  if (row.auto_retry_count >= settings.maxAttempts) return false;
  const since = Math.max(Date.parse(row.auto_retried_at ?? row.updated_at), Date.parse(row.updated_at));
  return now - since >= autoRetryDelayMs(settings, row.auto_retry_count);
};

// A manual queue or retry gets a fresh budget: the user asked for it, so the cap starts over.
// Never called from an automatic attempt, or one dead peer would retry forever.
export const resetAutoRetryAttempts = (db: DatabaseSync, releaseId: number): void => {
  db.prepare(
    "UPDATE releases SET auto_retry_count = 0, auto_retried_at = NULL, escalation_pending = 0, escalation_at = NULL WHERE release_id = ?",
  ).run(releaseId);
};

// Failed downloads retried on the interval from Settings, with the wait doubling per attempt and a cap.
// Only download errors are retried: a failed search needs a new search, which stays a manual action.
export const autoRetryFailedReleases = async (
  db: DatabaseSync,
  retry: (releaseId: number) => Promise<unknown>,
  onExhausted?: (releaseId: number) => void,
  // Absent means "assume the link is up": the caller that knows about Soulseek passes this.
  isLinkUp?: () => Promise<boolean>,
): Promise<number> => {
  const settings = loadAutoRetrySettings(db);
  if (!settings.enabled) return 0;
  // A dead engine would spend the whole budget on attempts that could not run, then give up for good. The wait
  // resets only after an attempt, so skipping here leaves every release exactly where it was.
  if (isLinkUp !== undefined && !(await isLinkUp())) return 0;

  const rows = db
    .prepare(
      `SELECT release_id, updated_at, auto_retried_at, auto_retry_count FROM releases
       WHERE status = 'failed' AND ${IS_DOWNLOAD_ERROR_SQL}
         AND (failure_reason IS NULL OR failure_reason <> ?)
       ORDER BY release_id`,
    )
    .all(FAILURE_REASON.library_move) as FailedRow[];

  const markExhausted = db.prepare("UPDATE releases SET auto_retry_count = ? WHERE release_id = ?");
  for (const row of rows) {
    if (row.auto_retry_count !== settings.maxAttempts) continue;
    markExhausted.run(exhaustedCount(settings), row.release_id);
    logActivity(db, {
      level: "warn",
      scope: "download",
      releaseId: row.release_id,
      message: `Auto-retry stopped after ${settings.maxAttempts} attempts. Retry by hand to give it another go.`,
    });
    onExhausted?.(row.release_id);
  }

  const now = Date.now();
  const due = rows
    .filter((row) => row.auto_retry_count < settings.maxAttempts && isDue(row, settings, now))
    .slice(0, AUTO_RETRY_PER_TICK);
  if (due.length === 0) return 0;

  // Stamped before the attempt: a retry held back (its peer skipped as offline) still waits a full delay.
  const stamp = db.prepare(
    "UPDATE releases SET auto_retried_at = ?, auto_retry_count = auto_retry_count + 1 WHERE release_id = ?",
  );
  const stampNow = new Date(now).toISOString();
  for (const row of due) stamp.run(stampNow, row.release_id);

  for (const [index, row] of due.entries()) {
    if (index > 0) await sleep(AUTO_RETRY_PACE_MS);
    try {
      await retry(row.release_id);
    } catch {
      // Left failed; the next delay tries again.
    }
  }

  const nextMinutes = Math.round(autoRetryDelayMs(settings, 1) / 60_000);
  logActivity(db, {
    level: "info",
    scope: "download",
    releaseId: null,
    message: `Auto-retry: ${due.length} failed ${due.length === 1 ? "release" : "releases"} retried. The wait doubles from ${settings.minutes} min, so the next attempt is in at least ${nextMinutes} min.`,
  });
  return due.length;
};
