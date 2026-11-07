import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { withTransaction } from "../db/transaction.ts";
import { emitChange } from "../live/events.ts";
import { parseCollectionCsv } from "./parse-collection-csv.ts";
import { upsertNewReleases } from "./upsert-new-releases.ts";
import { writeCollectionFields } from "../discogs/write-fields.ts";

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

export const importCollection = (db: DatabaseSync, input: ImportInput): ImportSummary => {
  const parsed = parseCollectionCsv(input.text);
  const fileSha256 = createHash("sha256").update(input.text).digest("hex");

  const exists = db.prepare("SELECT 1 AS present FROM releases WHERE release_id = ?");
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

    // New rows go through the shared seam, so the CSV and the Discogs sync build identical rows.
    const newRecords = parsed.records.filter((record) => exists.get(record.releaseId) === undefined);
    const { inserted: recordsNew } = upsertNewReleases(db, newRecords, input.importedAt);
    // The same writer the Discogs sync uses, so an import and a sync cannot disagree about a field.
    const recordsUpdated = writeCollectionFields(db, parsed.records, input.importedAt);

    for (const record of parsed.records) touchLastSeen.run(importId, record.releaseId);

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
