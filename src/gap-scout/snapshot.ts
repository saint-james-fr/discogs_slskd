import type { DatabaseSync } from "node:sqlite";

import { readVolumeReachability, volumeOutageMessage, type VolumePaths } from "../downloads/volume-reachability.ts";
import { incompleteAlbumReleaseIds } from "../releases/incomplete-album.ts";
import { gapReadinessOf } from "../releases/gap-readiness.ts";
import { canStartBackgroundSearch } from "../search/search-idle.ts";
import { loadGapScoutSettings, type GapScoutSettings } from "./settings.ts";

export type GapScoutSnapshot = GapScoutSettings & {
  backlog: number;
  fullyReadyCount: number;
  pausedReason: string | null;
};

export const gapScoutSnapshot = (db: DatabaseSync, volumePaths: VolumePaths): GapScoutSnapshot => {
  const settings = loadGapScoutSettings(db);
  const backlog = incompleteAlbumReleaseIds(db);
  let fullyReadyCount = 0;
  for (const releaseId of backlog) {
    const readiness = gapReadinessOf(db, releaseId);
    if (readiness?.fullyReady === true) fullyReadyCount += 1;
  }
  const volume = readVolumeReachability(volumePaths);
  const pausedReason = !volume.ok
    ? volumeOutageMessage(volume)
    : canStartBackgroundSearch(db)
      ? null
      : "Search queue is busy — gap scout waits so your hunts go first.";
  return {
    ...settings,
    backlog: backlog.length,
    fullyReadyCount,
    pausedReason,
  };
};