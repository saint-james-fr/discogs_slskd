import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { emitChange } from "../live/events.ts";
import { upsertNewReleases } from "../import/upsert-new-releases.ts";
import type { DiscogsClient } from "./client.ts";
import { toCollectionRecord } from "./map-item.ts";
import { writeDiscogsMetadata } from "./write-metadata.ts";

export type SyncSummary = {
  requests: number;
  inserted: number;
  // Existing rows whose genres, styles or covers changed.
  updated: number;
  unchanged: number;
};

export type SyncInput = {
  client: DiscogsClient;
  maxPages?: number;
  now?: () => Date;
  // Walks every page instead of stopping at the first known one, so a record added long ago is still found.
  full?: boolean;
};

const DEFAULT_MAX_PAGES = 200;

// Adds releases that exist on Discogs but not here, and refreshes their metadata in the same pass.
// Strictly additive: a record removed from Discogs keeps its row (R38).
// Pages newest-first and stops once a whole page is already known, so a routine run costs one request (R40).
// `full` drops that stop, which is the only way to find a record added long ago and still sitting deep in the pages.
export const syncCollection = async (db: DatabaseSync, input: SyncInput): Promise<SyncSummary> => {
  const now = (input.now ?? (() => new Date()))().toISOString();
  const maxPages = input.maxPages ?? DEFAULT_MAX_PAGES;
  const full = input.full ?? false;

  let requests = 0;
  let inserted = 0;
  let updated = 0;
  let unchanged = 0;

  for (let page = 1; page <= maxPages; page += 1) {
    const response = await input.client.fetchCollectionPage({ page, sort: "added", sortOrder: "desc" });
    requests += 1;

    const summary = withTransaction(db, () => {
      const known = db.prepare("SELECT 1 AS present FROM releases WHERE release_id = ?");
      const unknown = response.releases.filter((item) => known.get(item.basic_information.id) === undefined);
      // New rows go through the shared seam, so they look exactly like a CSV-imported row (R42).
      const { inserted: added } = upsertNewReleases(db, unknown.map(toCollectionRecord), now);
      return { added, ...writeDiscogsMetadata(db, response.releases, now) };
    });

    inserted += summary.added;
    updated += summary.updated;
    unchanged += summary.unchanged;

    // Nothing new on this page means everything older is already stored: the walk is done.
    if (summary.added === 0 && !full) break;
    if (page >= response.pagination.pages) break;
  }

  if (inserted > 0 || updated > 0) emitChange({ kind: "collection" });
  return { requests, inserted, updated, unchanged };
};
