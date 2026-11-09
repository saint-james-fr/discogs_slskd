import type { DatabaseSync } from "node:sqlite";

import type { BatchRunner } from "../batches/batch-runner.ts";
import { RELEASE_STATUS } from "../db/schema.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { belowFloorOnly } from "../releases/list-releases.ts";
import { readSetting, writeSetting } from "../settings/store.ts";

// Peers come and go, so the fallback-only answer of yesterday is not final. The releases the Waiting view shows under
// "Low quality" are searched again at the first boot of each day.
const LAST_RUN_SETTING = "low_quality_research_date";

// The same releases the Waiting view's "Low quality" tab lists: waiting with candidates, every one below the floor.
// belowFloorOnly is the rule the tab uses, so this cannot drift from what the user sees.
const lowQualityReleaseIds = (db: DatabaseSync): number[] => {
  const waiting = (
    db
      .prepare("SELECT release_id FROM releases WHERE status = ? AND in_collection = 1 ORDER BY release_id")
      .all(RELEASE_STATUS.candidates_found) as { release_id: number }[]
  ).map((row) => row.release_id);
  const below = belowFloorOnly(db, waiting);
  return waiting.filter((releaseId) => below.has(releaseId));
};

// Returns how many releases were queued for a new search. Call once at startup, after the runner resumed.
export const reSearchLowQualityDaily = (db: DatabaseSync, runner: BatchRunner, today = new Date()): number => {
  const date = today.toISOString().slice(0, 10);
  // Stamped even when there is nothing to search, so the day is spent for good.
  if (readSetting(db, LAST_RUN_SETTING) === date) return 0;
  writeSetting(db, LAST_RUN_SETTING, date);

  const releaseIds = lowQualityReleaseIds(db);
  if (releaseIds.length === 0) return 0;
  const started = runner.start(releaseIds);
  if (started.kind === "nothing_eligible") return 0;
  logActivity(db, {
    level: "info",
    scope: "search",
    releaseId: null,
    message: `First start of the day: searched ${started.accepted.length} releases again that only had below-floor candidates.`,
  });
  return started.accepted.length;
};
