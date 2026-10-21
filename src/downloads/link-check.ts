import type { DatabaseSync } from "node:sqlite";

import { logActivity } from "../monitor/activity-log.ts";
import type { SlskdClient } from "../slskd/client.ts";
import type { ClockStore } from "./clock-store.ts";

// The app's link to slskd works when slskd answers and both the Soulseek connection and the login are up (KTD3).
// Any error, or a 5xx, counts as down. A login that dropped counts as down too.
const isLinkUp = async (client: SlskdClient): Promise<boolean> => {
  try {
    const server = await client.getServer();
    return server.isConnected && server.isLoggedIn;
  } catch {
    return false;
  }
};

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
      if (!(await isLinkUp(deps.client))) {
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
