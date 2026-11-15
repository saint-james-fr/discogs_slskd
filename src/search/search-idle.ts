import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS } from "../db/schema.ts";

export const SEARCH_IDLE_LOW_WATERMARK = 12;

export const waitingReleaseCount = (db: DatabaseSync): number =>
  (
    db
      .prepare("SELECT COUNT(*) AS n FROM releases WHERE status IN (?, ?)")
      .get(RELEASE_STATUS.search_queued, RELEASE_STATUS.searching) as { n: number }
  ).n;

export const canStartBackgroundSearch = (
  db: DatabaseSync,
  options?: { lowWatermark?: number },
): boolean => waitingReleaseCount(db) < (options?.lowWatermark ?? SEARCH_IDLE_LOW_WATERMARK);