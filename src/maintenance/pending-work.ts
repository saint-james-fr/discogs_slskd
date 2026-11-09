import type { DatabaseSync } from "node:sqlite";

import type { QueueDescription } from "../batches/batch-runner.ts";
import { RELEASE_STATUS } from "../db/schema.ts";
import { loadAutoHuntSettings } from "../settings/auto-hunt-settings.ts";

export type PendingWorkSnapshot = {
  searchQueued: number;
  searching: number;
  batchesQueued: number;
  batchesRunning: number;
  downloadsQueued: number;
  downloadsDownloading: number;
  autoHuntEnabled: boolean;
  slskdConfigured: boolean;
};

const countStatus = (db: DatabaseSync, status: string): number =>
  (
    db
      .prepare("SELECT COUNT(*) AS n FROM releases WHERE in_collection = 1 AND status = ?")
      .get(status) as { n: number }
  ).n;

export const readPendingWork = (
  db: DatabaseSync,
  queue: QueueDescription | null,
  slskdConfigured: boolean,
): PendingWorkSnapshot => {
  const batchesQueued = queue?.queued.length ?? 0;
  const batchesRunning = queue?.running.length ?? 0;
  return {
    searchQueued: countStatus(db, RELEASE_STATUS.search_queued),
    searching: countStatus(db, RELEASE_STATUS.searching),
    batchesQueued,
    batchesRunning,
    downloadsQueued: countStatus(db, RELEASE_STATUS.queued),
    downloadsDownloading: countStatus(db, RELEASE_STATUS.downloading),
    autoHuntEnabled: loadAutoHuntSettings(db).enabled,
    slskdConfigured,
  };
};
