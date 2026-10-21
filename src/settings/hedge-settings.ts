import type { DatabaseSync } from "node:sqlite";

// Hedging sends a slow queued file to a second peer (KTD8). Off until the peer-etiquette question is answered.
export const DEFAULT_HEDGE_ENABLED = false;

export const loadHedgeEnabled = (db: DatabaseSync): boolean => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("hedge_enabled") as
    | { value: string }
    | undefined;
  if (row === undefined) return DEFAULT_HEDGE_ENABLED;
  return row.value === "1";
};
