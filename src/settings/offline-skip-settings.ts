import type { DatabaseSync } from "node:sqlite";

export const DEFAULT_OFFLINE_SKIP_MINUTES = 60;

// How long a peer that answered "appears to be offline" is skipped for every release (R1).
export const loadOfflineSkipMinutes = (db: DatabaseSync): number => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("offline_skip_minutes") as
    | { value: string }
    | undefined;
  const minutes = Number(row?.value);
  return Number.isInteger(minutes) && minutes > 0 ? minutes : DEFAULT_OFFLINE_SKIP_MINUTES;
};
