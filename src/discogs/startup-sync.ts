import type { DatabaseSync } from "node:sqlite";

import { reportError } from "../monitor/activity-log.ts";

import { syncCollection } from "./sync-collection.ts";
import type { DiscogsClient } from "./client.ts";
import { clearInitialSync, loadInitialSyncPending } from "../settings/startup-sync.ts";

// The collection load requested by the setup wizard: one sync at the first launch after setup, then the flag is
// cleared. On an empty database this is the whole collection, because syncCollection only stops early once a
// page holds nothing new.
//
// In the background, never awaited: a few thousand records take about twenty seconds, and nobody should watch a
// blank window for it. The browser fills in by itself, because syncCollection emits the collection change.
export const runPendingInitialSync = (db: DatabaseSync, client: DiscogsClient | null): void => {
  if (client === null || !loadInitialSyncPending(db)) return;
  // Cleared before the work starts: a wrong token must not retry the whole collection on every launch.
  clearInitialSync(db);
  void syncCollection(db, { client })
    .then((summary) => {
      console.log(
        `Discogs first sync: ${summary.inserted} added, ${summary.refreshed} refreshed, ${summary.unchanged} unchanged.`,
      );
    })
    .catch((error: unknown) => {
      // A wrong token or a Discogs outage must not stop the app from starting, but it must not be invisible either:
      // an empty library with no explanation is the worst outcome of a first run.
      reportError(db, { scope: "system", message: "Discogs first sync failed", error });
    });
};
