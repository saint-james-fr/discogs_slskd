import type { DatabaseSync } from "node:sqlite";

import { readSetting, writeSetting } from "./store.ts";

export const DEFAULT_OFFLINE_SKIP_MINUTES = 60;
export const MIN_OFFLINE_SKIP_MINUTES = 5;
export const MAX_OFFLINE_SKIP_MINUTES = 24 * 60;

// How long a peer that answered "appears to be offline" is skipped for every release (R1).
export const loadOfflineSkipMinutes = (db: DatabaseSync): number => {
  const minutes = Number(readSetting(db, "offline_skip_minutes"));
  return Number.isInteger(minutes) &&
    minutes >= MIN_OFFLINE_SKIP_MINUTES &&
    minutes <= MAX_OFFLINE_SKIP_MINUTES
    ? minutes
    : DEFAULT_OFFLINE_SKIP_MINUTES;
};

export const saveOfflineSkipMinutes = (db: DatabaseSync, minutes: number): number => {
  if (
    !Number.isInteger(minutes) ||
    minutes < MIN_OFFLINE_SKIP_MINUTES ||
    minutes > MAX_OFFLINE_SKIP_MINUTES
  ) {
    throw new Error(
      `offlineSkipMinutes must be an integer from ${MIN_OFFLINE_SKIP_MINUTES} to ${MAX_OFFLINE_SKIP_MINUTES}.`,
    );
  }
  writeSetting(db, "offline_skip_minutes", String(minutes));
  return loadOfflineSkipMinutes(db);
};
