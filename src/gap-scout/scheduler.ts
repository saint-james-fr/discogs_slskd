import type { DatabaseSync } from "node:sqlite";

import type { BatchRunner } from "../batches/batch-runner.ts";
import { RELEASE_STATUS } from "../db/schema.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { incompleteAlbumReleaseIds } from "../releases/incomplete-album.ts";
import { gapQueuePlanOf } from "../releases/gap-queue.ts";
import { canStartBackgroundSearch } from "../search/search-idle.ts";
import { latestCompletedSearchId } from "../search/latest-search.ts";
import { SEARCH_MODE } from "../search/search-mode.ts";
import { trackHuntQuery } from "../search/track-hunt-query.ts";
import { loadGapScoutSettings, saveGapScoutSettings } from "./settings.ts";

const SCOUT_DEBOUNCE_MS = 30_000;
const BUSY = new Set<string>([
  RELEASE_STATUS.search_queued,
  RELEASE_STATUS.searching,
  RELEASE_STATUS.queued,
  RELEASE_STATUS.downloading,
]);

export type GapScoutScheduler = {
  maybeIdleTick: () => void;
};

export const createGapScoutScheduler = (deps: {
  db: DatabaseSync;
  getRunner: () => BatchRunner | null;
}): GapScoutScheduler => {
  let tickBusy = false;

  const releaseRow = (releaseId: number): { artist: string; title: string; status: string } | undefined => {
    const row = deps.db
      .prepare("SELECT artist, title, status FROM releases WHERE release_id = ?")
      .get(releaseId) as { artist: string; title: string; status: string } | undefined;
    return row;
  };

  const planScout = (
    db: DatabaseSync,
    releaseId: number,
    settings: ReturnType<typeof loadGapScoutSettings>,
  ): { query: string; mode: typeof SEARCH_MODE.release | typeof SEARCH_MODE.track; label: string } | null => {
    const row = releaseRow(releaseId);
    if (row === undefined) return null;
    const latest = latestCompletedSearchId(db, releaseId);
    if (settings.albumPass && latest === null) {
      return {
        query: `${row.artist} ${row.title}`.trim(),
        mode: SEARCH_MODE.release,
        label: "album",
      };
    }
    if (!settings.trackPass) return null;
    const plan = gapQueuePlanOf(db, releaseId);
    if (plan === null || plan.missingOnNetwork.length === 0) return null;
    const missing = plan.missingOnNetwork[0];
    if (missing === undefined) return null;
    return {
      query: trackHuntQuery(row.artist, missing.title),
      mode: SEARCH_MODE.track,
      label: `track ${missing.position}`,
    };
  };

  return {
    maybeIdleTick: () => {
      if (tickBusy) return;
      const settings = loadGapScoutSettings(deps.db);
      if (!settings.scoutEnabled) return;
      if (!canStartBackgroundSearch(deps.db)) return;
      const runner = deps.getRunner();
      if (runner === null) return;

      const backlog = incompleteAlbumReleaseIds(deps.db);
      if (backlog.length === 0) return;

      tickBusy = true;
      try {
        const start = settings.roundRobinCursor % backlog.length;
        for (let offset = 0; offset < backlog.length; offset += 1) {
          const releaseId = backlog[(start + offset) % backlog.length]!;
          const row = releaseRow(releaseId);
          if (row === undefined || BUSY.has(row.status)) continue;

          const key = String(releaseId);
          const lastAt = settings.lastScoutAtByRelease[key];
          if (lastAt !== undefined && Date.now() - Date.parse(lastAt) < SCOUT_DEBOUNCE_MS) continue;

          const planned = planScout(deps.db, releaseId, settings);
          if (planned === null) continue;

          const result = runner.startManual(releaseId, planned.query, planned.mode);
          if (result.kind !== "started") continue;

          const nextLast = { ...settings.lastScoutAtByRelease, [key]: new Date().toISOString() };
          saveGapScoutSettings(deps.db, {
            roundRobinCursor: (start + offset + 1) % backlog.length,
            lastScoutAtByRelease: nextLast,
          });
          logActivity(deps.db, {
            level: "info",
            scope: "search",
            releaseId,
            message: `Scout: ${planned.label} hunt for ${row.artist} — ${row.title}`,
          });
          return;
        }
        saveGapScoutSettings(deps.db, { roundRobinCursor: (start + 1) % backlog.length });
      } finally {
        tickBusy = false;
      }
    },
  };
};