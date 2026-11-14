import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS } from "../db/schema.ts";
import type { CollectionRecord } from "./parse-collection-csv.ts";
import { stripDiscogsSuffix } from "./normalize.ts";

export type UpsertNewReleasesResult = {
  inserted: number;
  // Ids that already had a row. Their Discogs fields are left alone.
  skipped: number;
};

export type UpsertNewReleasesOptions = {
  // 1 for a collection record, 0 for a want. A want is a record the user does not hold, and every collection
  // count reads this flag, so marking it 1 would count it as owned. Defaults to 1: the collection is the rule.
  inCollection?: 0 | 1;
};

// "Pink Floyd" from "Pink Floyd (2)". Discogs disambiguates artist names with a numeric suffix.
const normalizeArtist = (artist: string): string => stripDiscogsSuffix(artist);

// The one place that decides what a brand-new release row looks like. Both the CSV import and the Discogs sync
// insert through here, so a field a new row gets cannot differ between the two paths.
// Call inside a transaction: this does not open one.
export const upsertNewReleases = (
  db: DatabaseSync,
  records: readonly CollectionRecord[],
  importedAt: string,
  options: UpsertNewReleasesOptions = {},
): UpsertNewReleasesResult => {
  const exists = db.prepare("SELECT 1 AS present FROM releases WHERE release_id = ?");
  const inCollection = options.inCollection ?? 1;
  const insert = db.prepare(`
    INSERT INTO releases (
      release_id, catalog_number, artist, artist_normalized, title, label, format,
      released_year, rating, collection_folder, date_added,
      media_condition, sleeve_condition, collection_notes,
      status, in_collection, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let inserted = 0;
  let skipped = 0;
  for (const record of records) {
    if (exists.get(record.releaseId) !== undefined) {
      skipped += 1;
      continue;
    }
    insert.run(
      record.releaseId,
      record.catalogNumber,
      record.artist,
      // Imported here rather than passed in, so both callers get the same normalization.
      normalizeArtist(record.artist),
      record.title,
      record.label,
      record.format,
      record.releasedYear,
      record.rating,
      record.collectionFolder,
      record.dateAdded,
      record.mediaCondition,
      record.sleeveCondition,
      record.collectionNotes,
      RELEASE_STATUS.not_searched,
      // A want is not a record the user holds: the collection counts read this flag (KTD2).
      inCollection,
      importedAt,
      importedAt,
    );
    inserted += 1;
  }
  return { inserted, skipped };
};
