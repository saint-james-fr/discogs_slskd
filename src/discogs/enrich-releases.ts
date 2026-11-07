import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { emitChange } from "../live/events.ts";
import type { DiscogsClient } from "./client.ts";
import { writeDiscogsMetadata } from "./write-metadata.ts";

export type EnrichSummary = {
  pages: number;
  updated: number;
  unchanged: number;
  // Releases Discogs returned that the database does not have. Insertion is the sync's job, not enrichment's.
  notInDb: number;
};

export type EnrichInput = {
  client: DiscogsClient;
  maxPages?: number;
  now?: () => Date;
};

// How many page requests one run may make. A 2,029-record collection is 21 pages.
const DEFAULT_MAX_PAGES = 200;

// Fills genres, styles and covers on releases that already exist. Never inserts, never removes, and never touches
// a field the CSV owns (R4, KTD3). Safe to run on demand: a second run changes nothing.
export const enrichReleases = async (db: DatabaseSync, input: EnrichInput): Promise<EnrichSummary> => {
  const now = (input.now ?? (() => new Date()))().toISOString();
  const maxPages = input.maxPages ?? DEFAULT_MAX_PAGES;

  let pages = 0;
  let updated = 0;
  let unchanged = 0;
  let notInDb = 0;

  for (let page = 1; page <= maxPages; page += 1) {
    const response = await input.client.fetchCollectionPage({ page });
    pages += 1;
    const summary = withTransaction(db, () => writeDiscogsMetadata(db, response.releases, now));
    updated += summary.updated;
    unchanged += summary.unchanged;
    // Only metadata columns are written here, so any item without a stored row is skipped and counted.
    const stored = response.releases.length - summary.updated - summary.unchanged;
    notInDb += stored;
    if (page >= response.pagination.pages) break;
  }

  // One event for the whole pass, like a CSV import (see .cursor/rules/live-updates-events.mdc).
  if (updated > 0) emitChange({ kind: "collection" });
  return { pages, updated, unchanged, notInDb };
};
