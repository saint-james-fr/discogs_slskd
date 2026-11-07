import type { DatabaseSync } from "node:sqlite";

import { readSetting } from "./store.ts";

export const DEFAULT_OFFLINE_SKIP_MINUTES = 60;

// How long a peer that answered "appears to be offline" is skipped for every release (R1).
export const loadOfflineSkipMinutes = (db: DatabaseSync): number => {
  const minutes = Number(readSetting(db, "offline_skip_minutes"));
  return Number.isInteger(minutes) && minutes > 0 ? minutes : DEFAULT_OFFLINE_SKIP_MINUTES;
};
