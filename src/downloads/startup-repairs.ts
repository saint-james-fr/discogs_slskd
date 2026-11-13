import type { DatabaseSync } from "node:sqlite";

import { repairAggressiveAutoRetryInterval } from "./auto-retry.ts";
import { repairEscalationBlockers } from "./post-retry-escalation.ts";

export type DownloadStartupRepairs = {
  intervalRaised: boolean;
  unblockedEscalations: number;
};

// Same work as server startup after schema repair: safe to run more than once.
export const runDownloadStartupRepairs = (db: DatabaseSync): DownloadStartupRepairs => ({
  intervalRaised: repairAggressiveAutoRetryInterval(db),
  unblockedEscalations: repairEscalationBlockers(db),
});
