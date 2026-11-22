import type { DatabaseSync } from "node:sqlite";

import { readVolumeReachability, type VolumePaths } from "../downloads/volume-reachability.ts";
import { emitChange } from "../live/events.ts";
import { logActivity } from "../monitor/activity-log.ts";
import { RELEASE_STATUS } from "../db/schema.ts";
import { gapQueuePlanOf, type GapQueueRequest } from "../releases/gap-queue.ts";
import { gapQueuePicksAboveFloor, gapReadinessOf } from "../releases/gap-readiness.ts";
import { incompleteAlbumReleaseIds } from "../releases/incomplete-album.ts";
import { loadGapScoutSettings } from "../gap-scout/settings.ts";

const BUSY = new Set<string>([
  RELEASE_STATUS.search_queued,
  RELEASE_STATUS.searching,
  RELEASE_STATUS.queued,
  RELEASE_STATUS.downloading,
]);

export type GapIncompletePolicyDeps = {
  db: DatabaseSync;
  queueGap: ((releaseId: number, request?: GapQueueRequest) => Promise<unknown>) | null;
  volumePaths: VolumePaths;
};

const isBacklogGapRelease = (db: DatabaseSync, releaseId: number): boolean =>
  incompleteAlbumReleaseIds(db).includes(releaseId);

const tryAutoQueueReady = async (deps: GapIncompletePolicyDeps, releaseId: number): Promise<void> => {
  if (deps.queueGap === null) return;
  const settings = loadGapScoutSettings(deps.db);
  if (!settings.autoQueueWhenReady) return;

  const readiness = gapReadinessOf(deps.db, releaseId);
  if (readiness === null || !readiness.fullyReady) return;

  const row = deps.db
    .prepare("SELECT status, artist, title FROM releases WHERE release_id = ?")
    .get(releaseId) as { status: string; artist: string; title: string } | undefined;
  if (row === undefined || BUSY.has(row.status)) return;

  const volume = await readVolumeReachability(deps.volumePaths);
  if (!volume.ok) return;

  const plan = gapQueuePlanOf(deps.db, releaseId);
  if (plan === null) return;

  const { positions, picks } = gapQueuePicksAboveFloor(plan);
  if (picks.length === 0) return;

  await deps.queueGap(releaseId, { positions, picks });
  logActivity(deps.db, {
    level: "info",
    scope: "download",
    releaseId,
    message: `Auto: queued ${picks.length} missing track${picks.length === 1 ? "" : "s"} for ${row.artist} — ${row.title}`,
  });
  emitChange({ kind: "release", releaseId });
};

export const applyIncompleteGapPolicy = async (
  deps: GapIncompletePolicyDeps,
  releaseId: number,
): Promise<void> => {
  if (!isBacklogGapRelease(deps.db, releaseId)) return;

  const readiness = gapReadinessOf(deps.db, releaseId);
  if (readiness !== null) {
    emitChange({ kind: "release", releaseId });
  }

  try {
    await tryAutoQueueReady(deps, releaseId);
  } catch (error) {
    console.error("Gap auto-queue failed", releaseId, error);
  }
};

// After opt-in or boot, backlog rows can already be fully ready without a fresh search.
export const sweepIncompleteGapAutoQueue = async (deps: GapIncompletePolicyDeps): Promise<void> => {
  for (const releaseId of incompleteAlbumReleaseIds(deps.db)) {
    await applyIncompleteGapPolicy(deps, releaseId);
  }
};

// Drain one eligible release per tick so download polls do not hammer queueGap.
export const maybeAutoQueueBacklogTick = async (deps: GapIncompletePolicyDeps): Promise<void> => {
  if (!loadGapScoutSettings(deps.db).autoQueueWhenReady) return;
  for (const releaseId of incompleteAlbumReleaseIds(deps.db)) {
    const readiness = gapReadinessOf(deps.db, releaseId);
    if (readiness === null || !readiness.fullyReady) continue;
    const row = deps.db
      .prepare("SELECT status FROM releases WHERE release_id = ?")
      .get(releaseId) as { status: string } | undefined;
    if (row === undefined || BUSY.has(row.status)) continue;
    await applyIncompleteGapPolicy(deps, releaseId);
    return;
  }
};