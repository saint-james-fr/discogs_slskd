import type { DatabaseSync } from "node:sqlite";

import { readVolumeReachability, volumeOutageMessage, type VolumePaths } from "../downloads/volume-reachability.ts";
import { RELEASE_STATUS } from "../db/schema.ts";
import { incompleteAlbumReleaseIds } from "../releases/incomplete-album.ts";
import { gapReadinessOf } from "../releases/gap-readiness.ts";
import { canStartBackgroundSearch } from "../search/search-idle.ts";
import { loadGapScoutSettings, type GapScoutSettings } from "./settings.ts";

const SCOUT_HUNT_STATUSES = [RELEASE_STATUS.search_queued, RELEASE_STATUS.searching] as const;

export type GapScoutActivity = "off" | "idle" | "paused" | "hunting";

export type GapScoutSnapshot = GapScoutSettings & {
  backlog: number;
  fullyReadyCount: number;
  pausedReason: string | null;
  activity: GapScoutActivity;
  /** Backlog release the scout (or any hunt) is searching now. */
  huntingReleaseId: number | null;
  activityLabel: string | null;
};

export const gapScoutSnapshot = async (db: DatabaseSync, volumePaths: VolumePaths): Promise<GapScoutSnapshot> => {
  const settings = loadGapScoutSettings(db);
  const backlog = incompleteAlbumReleaseIds(db);
  let fullyReadyCount = 0;
  for (const releaseId of backlog) {
    const readiness = gapReadinessOf(db, releaseId);
    if (readiness?.fullyReady === true) fullyReadyCount += 1;
  }
  const volume = await readVolumeReachability(volumePaths);
  const pausedReason = !volume.ok
    ? volumeOutageMessage(volume)
    : canStartBackgroundSearch(db)
      ? null
      : "Search queue is busy — gap scout waits so your hunts go first.";

  let huntingReleaseId: number | null = null;
  let activityLabel: string | null = null;
  if (settings.scoutEnabled) {
    const statusMarks = SCOUT_HUNT_STATUSES.map(() => "?").join(", ");
  // Still-missing rows leave the downloaded backlog while a scout hunt runs — match the lane, not library coverage.
    const hunting = db
      .prepare(
        `SELECT release_id, artist, title FROM releases
         WHERE in_collection = 1
           AND partial_mix_at IS NOT NULL
           AND incomplete_album_dismissed_at IS NULL
           AND status IN (${statusMarks})
         ORDER BY release_id
         LIMIT 1`,
      )
      .get(...SCOUT_HUNT_STATUSES) as { release_id: number; artist: string; title: string } | undefined;
    if (hunting !== undefined) {
      huntingReleaseId = hunting.release_id;
      activityLabel = `${hunting.artist} — ${hunting.title}`;
    }
  }

  const activity: GapScoutActivity = !settings.scoutEnabled
    ? "off"
    : huntingReleaseId !== null
      ? "hunting"
      : pausedReason !== null
        ? "paused"
        : "idle";

  return {
    ...settings,
    backlog: backlog.length,
    fullyReadyCount,
    pausedReason,
    activity,
    huntingReleaseId,
    activityLabel,
  };
};