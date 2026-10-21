import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { RELEASE_STATUS } from "../db/schema.ts";
import { emitChange } from "../live/events.ts";
import { parseCollectionCsv, type CollectionRecord } from "./parse-collection-csv.ts";
import { stripDiscogsSuffix } from "./normalize.ts";

export type ImportSummary = {
  importId: number;
  recordsTotal: number;
  duplicateRows: number;
  recordsNew: number;
  recordsUpdated: number;
};

export type ImportInput = {
  filename: string;
  text: string;
  importedAt: string;
};

// Discogs-owned columns. These are the only fields an import may change.
// search/download state is never touched here.
type DiscogsFields = {
  catalog_number: string;
  artist: string;
  artist_normalized: string;
  title: string;
  label: string | null;
  format: string | null;
  released_year: number | null;
  rating: number | null;
  collection_folder: string | null;
  date_added: string | null;
  media_condition: string | null;
  sleeve_condition: string | null;
  collection_notes: string | null;
};

const toDiscogsFields = (record: CollectionRecord): DiscogsFields => ({
  catalog_number: record.catalogNumber,
  artist: record.artist,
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

const DISCOGS_FIELD_KEYS = [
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
] as const satisfies readonly (keyof DiscogsFields)[];

const hasChanged = (stored: DiscogsFields, next: DiscogsFields): boolean =>
  DISCOGS_FIELD_KEYS.some((key) => stored[key] !== next[key]);

export const importCollection = (db: DatabaseSync, input: ImportInput): ImportSummary => {
  const parsed = parseCollectionCsv(input.text);
  const fileSha256 = createHash("sha256").update(input.text).digest("hex");

  const selectStored = db.prepare(`
    SELECT catalog_number, artist, artist_normalized, title, label, format,
           released_year, rating, collection_folder, date_added,
           media_condition, sleeve_condition, collection_notes
    FROM releases WHERE release_id = ?
  `);
  const insertRelease = db.prepare(`
    INSERT INTO releases (
      release_id, catalog_number, artist, artist_normalized, title, label, format,
      released_year, rating, collection_folder, date_added,
      media_condition, sleeve_condition, collection_notes,
      status, last_seen_import_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateDiscogsFields = db.prepare(`
    UPDATE releases SET
      catalog_number = ?, artist = ?, artist_normalized = ?, title = ?,
      label = ?, format = ?, released_year = ?, rating = ?,
      collection_folder = ?, date_added = ?, media_condition = ?,
      sleeve_condition = ?, collection_notes = ?, updated_at = ?
    WHERE release_id = ?
  `);
  const touchLastSeen = db.prepare(
    "UPDATE releases SET last_seen_import_id = ? WHERE release_id = ?",
  );
  const insertImport = db.prepare(`
    INSERT INTO imports (filename, file_sha256, imported_at, records_total,
                         duplicate_rows, records_new, records_updated)
    VALUES (?, ?, ?, ?, ?, 0, 0)
  `);
  const finishImport = db.prepare(
    "UPDATE imports SET records_new = ?, records_updated = ? WHERE id = ?",
  );

  const summary = withTransaction(db, () => {
    const importRun = insertImport.run(
      input.filename,
      fileSha256,
      input.importedAt,
      parsed.totalRows,
      parsed.duplicateRows,
    );
    const importId = Number(importRun.lastInsertRowid);

    let recordsNew = 0;
    let recordsUpdated = 0;

    for (const record of parsed.records) {
      const next = toDiscogsFields(record);
      const stored = selectStored.get(record.releaseId) as DiscogsFields | undefined;

      if (stored === undefined) {
        insertRelease.run(
          record.releaseId,
          next.catalog_number,
          next.artist,
          next.artist_normalized,
          next.title,
          next.label,
          next.format,
          next.released_year,
          next.rating,
          next.collection_folder,
          next.date_added,
          next.media_condition,
          next.sleeve_condition,
          next.collection_notes,
          RELEASE_STATUS.not_searched,
          importId,
          input.importedAt,
          input.importedAt,
        );
        recordsNew += 1;
      } else {
        if (hasChanged(stored, next)) {
          updateDiscogsFields.run(
            next.catalog_number,
            next.artist,
            next.artist_normalized,
            next.title,
            next.label,
            next.format,
            next.released_year,
            next.rating,
            next.collection_folder,
            next.date_added,
            next.media_condition,
            next.sleeve_condition,
            next.collection_notes,
            input.importedAt,
            record.releaseId,
          );
          recordsUpdated += 1;
        }
      }
      touchLastSeen.run(importId, record.releaseId);
    }

    finishImport.run(recordsNew, recordsUpdated, importId);

    return {
      importId,
      recordsTotal: parsed.totalRows,
      duplicateRows: parsed.duplicateRows,
      recordsNew,
      recordsUpdated,
    };
  });
  emitChange({ kind: "collection" });
  return summary;
};
