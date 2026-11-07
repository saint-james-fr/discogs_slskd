import type { DatabaseSync } from "node:sqlite";

import type { CollectionRecord } from "../import/parse-collection-csv.ts";
import { stripDiscogsSuffix } from "../import/normalize.ts";

// The columns the collection itself owns: everything a CSV row carries, and nothing a search or download writes.
export const COLLECTION_COLUMNS = [
  "catalog_number",
  "artist",
  "artist_normalized",
  "title",
  "label",
  "format",
  "released_year",
  "rating",
  "collection_folder",
  "date_added",
  "media_condition",
  "sleeve_condition",
  "collection_notes",
] as const;

type StoredFields = Record<(typeof COLLECTION_COLUMNS)[number], string | number | null>;

const valuesOf = (record: CollectionRecord): StoredFields => ({
  catalog_number: record.catalogNumber,
  artist: record.artist,
  // Imported here rather than passed in, so the CSV and the sync normalize the same way.
  artist_normalized: stripDiscogsSuffix(record.artist),
  title: record.title,
  label: record.label,
  format: record.format,
  released_year: record.releasedYear,
  rating: record.rating,
  collection_folder: record.collectionFolder,
  date_added: record.dateAdded,
  media_condition: record.mediaCondition,
  sleeve_condition: record.sleeveCondition,
  collection_notes: record.collectionNotes,
});

// Written by both the CSV import and the Discogs sync, so the two paths cannot disagree about what a
// collection field holds. Returns how many existing rows actually changed.
// Call inside a transaction. Rows that do not exist yet are skipped: insertion is upsertNewReleases' job.
export const writeCollectionFields = (
  db: DatabaseSync,
  records: readonly CollectionRecord[],
  now: string,
): number => {
  const select = db.prepare(`SELECT ${COLLECTION_COLUMNS.join(", ")} FROM releases WHERE release_id = ?`);
  const assignments = COLLECTION_COLUMNS.map((column) => `${column} = ?`).join(", ");
  const update = db.prepare(`UPDATE releases SET ${assignments}, updated_at = ? WHERE release_id = ?`);

  let updated = 0;
  for (const record of records) {
    const stored = select.get(record.releaseId) as StoredFields | undefined;
    if (stored === undefined) continue;
    const next = valuesOf(record);
    if (COLLECTION_COLUMNS.every((column) => stored[column] === next[column])) continue;
    update.run(...COLLECTION_COLUMNS.map((column) => next[column]), now, record.releaseId);
    updated += 1;
  }
  return updated;
};
