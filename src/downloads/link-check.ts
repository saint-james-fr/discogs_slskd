import type { DatabaseSync } from "node:sqlite";

import { logActivity } from "../monitor/activity-log.ts";
import type { SlskdClient } from "../slskd/client.ts";
import { isSlskdLinkUp } from "../slskd/link.ts";
import type { ClockStore } from "./clock-store.ts";

type LinkState = "unknown" | "up" | "down";

export type LinkMonitor = {
  // Runs on every poll tick, whether or not downloads are pending.
  check: () => Promise<void>;
};

// Clears every offline skip when the link comes back after an outage (R4). The first answer after startup is not a
// return, so skips kept across a restart survive it. A clear that cannot reach Redis is retried on the next tick.
export const createLinkMonitor = (deps: {
  db: DatabaseSync;
  client: SlskdClient;
  clock?: ClockStore;
}): LinkMonitor => {
  let state: LinkState = "unknown";
  return {
    check: async () => {
      if (!(await isSlskdLinkUp(deps.client))) {
        state = "down";
        return;
      }
      if (state === "down" && deps.clock !== undefined) {
        const cleared = await deps.clock.clearAllSkips();
        if (cleared === null) return;
        logActivity(deps.db, {
          level: "info",
          scope: "download",
          releaseId: null,
          message: `slskd link is back. Cleared ${cleared} offline ${cleared === 1 ? "skip" : "skips"}.`,
        });
      }
      state = "up";
    },
  };
};
