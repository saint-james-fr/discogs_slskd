import type { DatabaseSync } from "node:sqlite";

import { readSetting } from "./store.ts";

// Hedging sends a slow queued file to a second peer (KTD8). Off until the peer-etiquette question is answered:
// the flag only exists when someone turns it on, and an absent row reads as off.
export const loadHedgeEnabled = (db: DatabaseSync): boolean => readSetting(db, "hedge_enabled") === "1";
