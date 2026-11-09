import type { DatabaseSync } from "node:sqlite";

import { readSetting, writeSetting } from "./store.ts";

// A one-shot: the wizard's last step can ask for the collection to be brought in during setup. It is stored as
// a pending flag rather than an action, because at the moment the wizard writes it the server has no Discogs
// client yet (the credentials only exist after the restart that follows). The next boot sees the flag, syncs
// once, and clears it.
//
// Deliberately not a recurring setting: after the first sync, updating the collection is "Check for new
// records" in Settings, pressed when the user wants it.

const INITIAL_SYNC_KEY = "discogs_initial_sync";

export const markInitialSyncPending = (db: DatabaseSync): void => {
  writeSetting(db, INITIAL_SYNC_KEY, "pending");
};

// True at most once per request: the caller clears it, so a crash mid-sync does not re-walk the collection on
// every launch that follows.
export const loadInitialSyncPending = (db: DatabaseSync): boolean =>
  readSetting(db, INITIAL_SYNC_KEY) === "pending";

export const clearInitialSync = (db: DatabaseSync): void => {
  writeSetting(db, INITIAL_SYNC_KEY, "done");
};
