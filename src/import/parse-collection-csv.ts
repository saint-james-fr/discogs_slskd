import { parse } from "csv-parse/sync";

export const EXPECTED_HEADERS = [
  "Catalog#",
  "Artist",
  "Title",
  "Label",
  "Format",
  "Rating",
  "Released",
  "release_id",
  "CollectionFolder",
  "Date Added",
  "Collection Media Condition",
  "Collection Sleeve Condition",
  "Collection Notes",
] as const;

export type CollectionRecord = {
  releaseId: number;
  catalogNumber: string;
  artist: string;
  title: string;
  label: string | null;
  format: string | null;
  releasedYear: number | null;
  rating: number | null;
  collectionFolder: string | null;
  dateAdded: string | null;
  mediaCondition: string | null;
  sleeveCondition: string | null;
  collectionNotes: string | null;
};

export type ParsedCollection = {
  // One record per release_id. When a release_id appears more than once,
  // the later row in the file wins.
  records: CollectionRecord[];
  // Every parsed data row, including duplicates.
  totalRows: number;
  duplicateRows: number;
};

export class CollectionCsvError extends Error {}

const emptyToNull = (value: string | undefined): string | null => {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
};

const parseOptionalInt = (value: string | undefined): number | null => {
  const text = emptyToNull(value);
  if (text === null) return null;
  const parsed = Number(text);
  return Number.isInteger(parsed) ? parsed : null;
};

// Discogs uses 0 for "year unknown".
const parseYear = (value: string | undefined): number | null => {
  const year = parseOptionalInt(value);
  return year !== null && year > 0 ? year : null;
};

const toRecord = (row: Record<string, string>, line: number): CollectionRecord => {
  const releaseId = Number(row["release_id"]);
  if (!Number.isInteger(releaseId) || releaseId <= 0) {
    throw new CollectionCsvError(`Line ${line}: invalid release_id "${row["release_id"]}"`);
  }
  const artist = emptyToNull(row["Artist"]);
  const title = emptyToNull(row["Title"]);
  if (artist === null || title === null) {
    throw new CollectionCsvError(`Line ${line}: Artist and Title are required`);
  }
  return {
    releaseId,
    catalogNumber: emptyToNull(row["Catalog#"]) ?? "",
    artist,
    title,
    label: emptyToNull(row["Label"]),
    format: emptyToNull(row["Format"]),
    releasedYear: parseYear(row["Released"]),
    rating: parseOptionalInt(row["Rating"]),
    collectionFolder: emptyToNull(row["CollectionFolder"]),
    dateAdded: emptyToNull(row["Date Added"]),
    mediaCondition: emptyToNull(row["Collection Media Condition"]),
    sleeveCondition: emptyToNull(row["Collection Sleeve Condition"]),
    collectionNotes: emptyToNull(row["Collection Notes"]),
  };
};

export const parseCollectionCsv = (text: string): ParsedCollection => {
  let rows: Record<string, string>[];
  try {
    rows = parse(text, {
      columns: true,
      bom: true,
      skip_empty_lines: true,
    });
  } catch (error) {
    throw new CollectionCsvError(`Invalid CSV: ${(error as Error).message}`);
  }

  const headers = Object.keys(rows[0] ?? {});
  const missing = EXPECTED_HEADERS.filter((header) => !headers.includes(header));
  if (missing.length > 0) {
    throw new CollectionCsvError(`Missing headers: ${missing.join(", ")}`);
  }

  const byReleaseId = new Map<number, CollectionRecord>();
  rows.forEach((row, index) => {
    // +2: one for the header row, one for 1-based line numbers.
    const record = toRecord(row, index + 2);
    byReleaseId.set(record.releaseId, record);
  });

  return {
    records: [...byReleaseId.values()],
    totalRows: rows.length,
    duplicateRows: rows.length - byReleaseId.size,
  };
};
