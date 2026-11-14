import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { emitChange } from "../live/events.ts";
import { upsertNewReleases } from "../import/upsert-new-releases.ts";
import type { CollectionRecord } from "../import/parse-collection-csv.ts";
import type { DiscogsClient } from "./client.ts";
import { fieldIdsOf, toCollectionRecord, type CollectionRecordContext } from "./map-item.ts";
import { writeCollectionFields } from "./write-fields.ts";
import { writeDiscogsMetadata } from "./write-metadata.ts";
import { syncWantlist, type SyncWantlistSummary } from "./sync-wantlist.ts";

export type SyncSummary = {
  requests: number;
  inserted: number;
  // Existing rows whose genres, styles or covers changed.
  updated: number;
  unchanged: number;
  // Existing rows whose artist, title, label, format, year, folder or collection fields changed.
  refreshed: number;
  // The wantlist half. Absent when the caller skipped it.
  wantlist?: SyncWantlistSummary;
};

export type SyncInput = {
  client: DiscogsClient;
  maxPages?: number;
  now?: () => Date;
  // Walks every page instead of stopping at the first known one, so a record added long ago is still found.
  full?: boolean;
  // Off when a caller wants the collection only. The route leaves it on, so one button keeps both in step.
  wantlist?: boolean;
};

const DEFAULT_MAX_PAGES = 200;

// Adds releases that exist on Discogs but not here, and refreshes their fields in the same pass.
// This is a complete import on its own: a fresh database fills from Discogs, with no CSV (R42).
// Strictly additive: a record removed from Discogs keeps its row (R38).
// Pages newest-first and stops once a whole page is already known, so a routine run costs three requests (R40):
// the folders, the custom field ids, and the first page.
// `full` drops that stop, which is the only way to find a record added long ago and still sitting deep in the pages.
export const syncCollection = async (db: DatabaseSync, input: SyncInput): Promise<SyncSummary> => {
  const now = (input.now ?? (() => new Date()))().toISOString();
  const maxPages = input.maxPages ?? DEFAULT_MAX_PAGES;
  const full = input.full ?? false;

  const context = await readContext(input.client);
  let requests = 2;
  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  let refreshed = 0;

  for (let page = 1; page <= maxPages; page += 1) {
    const response = await input.client.fetchCollectionPage({ page, sort: "added", sortOrder: "desc" });
    requests += 1;

    const records = response.releases.map((item) => toCollectionRecord(item, context));
    const summary = withTransaction(db, () => {
      const known = db.prepare("SELECT 1 AS present FROM releases WHERE release_id = ?");
      const unknown: CollectionRecord[] = [];
      const stored: CollectionRecord[] = [];
      for (const record of records) (known.get(record.releaseId) === undefined ? unknown : stored).push(record);
      // New rows go through the shared seam, so they look exactly like a CSV-imported row (R42).
      const { inserted: added } = upsertNewReleases(db, unknown, now);
      return {
        added,
        refreshed: writeCollectionFields(db, stored, now),
        ...writeDiscogsMetadata(db, response.releases, now),
      };
    });

    inserted += summary.added;
    updated += summary.updated;
    unchanged += summary.unchanged;
    refreshed += summary.refreshed;

    // Nothing new on this page means everything older is already stored: the walk is done.
    if (summary.added === 0 && !full) break;
    if (page >= response.pagination.pages) break;
  }

  if (inserted > 0 || updated > 0 || refreshed > 0) emitChange({ kind: "collection" });

  // After the collection, so a record on both lists is one row with both flags (R7). A wantlist failure must not
  // undo a collection pass that already committed, so it is reported, not thrown.
  const wantlist =
    input.wantlist === false
      ? undefined
      : await syncWantlist(db, { client: input.client, ...(full ? { full } : {}) });

  return { requests, inserted, updated, unchanged, refreshed, ...(wantlist !== undefined ? { wantlist } : {}) };
};

// Folder names and custom field ids, both of which a collection item only carries by id. A collection whose
// folders cannot be read still syncs; the folder is then left empty rather than failing the whole run.
const readContext = async (client: DiscogsClient): Promise<CollectionRecordContext> => {
  const [folders, fields] = await Promise.all([
    client.fetchFolders().catch(() => []),
    client.fetchFields().catch(() => []),
  ]);
  return {
    folderNames: new Map(folders.map((folder) => [folder.id, folder.name])),
    fieldIds: fieldIdsOf(fields),
  };
};
