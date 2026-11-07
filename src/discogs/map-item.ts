import type { CollectionRecord } from "../import/parse-collection-csv.ts";
import type { DiscogsCollectionItem } from "./client.ts";

// Discogs writes an empty string when a record has no cover.
const urlOrNull = (value: string): string | null => (value.trim() === "" ? null : value.trim());

// "Vinyl" + ["LP", "Album"] reads as "Vinyl, LP, Album", the shape the CSV's Format column uses.
const formatOf = (item: DiscogsCollectionItem): string | null => {
  const [first] = item.basic_information.formats;
  if (first === undefined) return null;
  const parts = [first.name, ...(first.descriptions ?? [])].filter((part) => part.trim() !== "");
  return parts.length === 0 ? null : parts.join(", ");
};

// The CSV joins several labels with ", ". Matched here so a synced row reads like an imported one.
const labelsOf = (item: DiscogsCollectionItem): string | null => {
  const names = item.basic_information.labels.map((label) => label.name.trim()).filter((name) => name !== "");
  return names.length === 0 ? null : names.join(", ");
};

const catalogNumberOf = (item: DiscogsCollectionItem): string => {
  const numbers = item.basic_information.labels
    .map((label) => label.catno.trim())
    .filter((catno) => catno !== "");
  return numbers.join(", ");
};

// Discogs stores 2020-01-19T14:19:11-08:00; the CSV and the app use "YYYY-MM-DD HH:MM:SS".
const dateAddedOf = (item: DiscogsCollectionItem): string | null => {
  const trimmed = item.date_added.trim();
  if (trimmed === "") return null;
  return trimmed.slice(0, 19).replace("T", " ");
};

// A Discogs item as the same record shape a CSV row produces, so one upsert serves both paths.
export const toCollectionRecord = (item: DiscogsCollectionItem): CollectionRecord => {
  const info = item.basic_information;
  return {
    releaseId: info.id,
    catalogNumber: catalogNumberOf(item),
    artist: info.artists[0]?.name.trim() ?? "",
    title: info.title.trim(),
    label: labelsOf(item),
    format: formatOf(item),
    // Discogs uses 0 for "year unknown", like the CSV.
    releasedYear: Number.isInteger(info.year) && info.year > 0 ? info.year : null,
    // The CSV owns these. A synced record takes them empty rather than guessing.
    rating: null,
    collectionFolder: null,
    dateAdded: dateAddedOf(item),
    mediaCondition: null,
    sleeveCondition: null,
    collectionNotes: null,
  };
};

export type DiscogsMetadata = {
  genres: string | null;
  styles: string | null;
  coverUrl: string | null;
  thumbUrl: string | null;
};

// Genres and styles are stored as JSON arrays so json_each can count and filter them.
const jsonArrayOrNull = (values: string[]): string | null => {
  const kept = values.map((value) => value.trim()).filter((value) => value !== "");
  return kept.length === 0 ? null : JSON.stringify(kept);
};

export const metadataOf = (item: DiscogsCollectionItem): DiscogsMetadata => ({
  genres: jsonArrayOrNull(item.basic_information.genres ?? []),
  styles: jsonArrayOrNull(item.basic_information.styles ?? []),
  coverUrl: urlOrNull(item.basic_information.cover_image ?? ""),
  thumbUrl: urlOrNull(item.basic_information.thumb ?? ""),
});
