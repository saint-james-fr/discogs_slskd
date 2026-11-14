import type { CollectionRecord } from "../import/parse-collection-csv.ts";
import type {
  DiscogsArtistRef,
  DiscogsCollectionField,
  DiscogsCollectionItem,
  DiscogsFormatRef,
  DiscogsLabelRef,
} from "./client.ts";

// Discogs writes an empty string when a record has no cover.
const urlOrNull = (value: string): string | null => (value.trim() === "" ? null : value.trim());

// "Vinyl" + ["LP", "Album"] reads as "Vinyl, LP, Album". A double LP keeps its count as "2xVinyl, LP, Album".
// Takes the array, not a collection item, so a database release is mapped by the same rule.
export const formatLine = (formats: readonly DiscogsFormatRef[]): string | null => {
  const parts = formats.map((format) => {
    const fields = [format.name, ...(format.descriptions ?? [])].filter((part) => part.trim() !== "");
    const copies = Number(format.qty ?? "1");
    if (fields.length === 0) return "";
    if (Number.isInteger(copies) && copies > 1) fields[0] = `${copies}x${fields[0]}`;
    return fields.join(", ");
  });
  const joined = parts.filter((part) => part !== "").join("; ");
  return joined === "" ? null : joined;
};

// The CSV joins several labels with ", ". Matched here so a synced row reads like an imported one.
export const labelLine = (labels: readonly DiscogsLabelRef[]): string | null => {
  const names = labels.map((label) => label.name.trim()).filter((name) => name !== "");
  return names.length === 0 ? null : names.join(", ");
};

export const catalogLine = (labels: readonly DiscogsLabelRef[]): string => {
  const numbers = labels.map((label) => label.catno.trim()).filter((catno) => catno !== "");
  return numbers.join(", ");
};

// "Domu Feat. Face" from [{Domu, join:"Feat."}, {Face}]. The CSV writes the same string, so the join text goes
// between the names rather than after each one.
export const artistLine = (artists: readonly DiscogsArtistRef[]): string =>
  artists.reduce((text, artist, index) => {
    const name = artist.name.trim();
    if (index === 0) return name;
    const join = (artists[index - 1]?.join ?? "").trim();
    if (join === "") return `${text} ${name}`;
    // "," and ";" already read as a separator; every other join ("Feat.", "&", "/", "Vs") needs a space.
    return /^[,;]$/.test(join) ? `${text}${join} ${name}` : `${text} ${join} ${name}`;
  }, "");

// Discogs stores 2020-01-19T14:19:11-08:00; the CSV and the app use "YYYY-MM-DD HH:MM:SS".
const dateAddedOf = (item: DiscogsCollectionItem): string | null => {
  const trimmed = item.date_added.trim();
  if (trimmed === "") return null;
  return trimmed.slice(0, 19).replace("T", " ");
};

// The wantlist entry as the same collection record a collection item maps to, plus the date the user wanted it.
// A want item carries no folder and no custom fields, so those stay null rather than borrowing the collection's:
// saying "folder: Uncategorized" for a record the user does not own would be a lie the Library could display.
// Sharing toCollectionRecord means a release that is both wanted and owned cannot describe itself two ways.
export const toWantRecord = (
  item: DiscogsCollectionItem,
): { record: CollectionRecord; wantlistAddedAt: string | null } => ({
  record: toCollectionRecord(item, { folderNames: new Map(), fieldIds: { media: null, sleeve: null, notes: null } }),
  wantlistAddedAt: dateAddedOf(item),
});

// Which custom field holds what. Discogs creates the three for every account, but a user can rename them,
// so the ids come from the fields endpoint rather than being assumed.
export type DiscogsFieldIds = {
  media: number | null;
  sleeve: number | null;
  notes: number | null;
};

const fieldIdNamed = (fields: readonly DiscogsCollectionField[], match: RegExp): number | null =>
  fields.find((field) => match.test(field.name.toLowerCase()))?.id ?? null;

export const fieldIdsOf = (fields: readonly DiscogsCollectionField[]): DiscogsFieldIds => ({
  media: fieldIdNamed(fields, /media/),
  sleeve: fieldIdNamed(fields, /sleeve/),
  notes: fieldIdNamed(fields, /note/),
});

// A copy's value for one custom field, empty when it is not set.
const noteOf = (item: DiscogsCollectionItem, fieldId: number | null): string | null => {
  if (fieldId === null) return null;
  const note = (item.notes ?? []).find((entry) => entry.field_id === fieldId);
  return note === undefined ? null : urlOrNull(note.value);
};

export type CollectionRecordContext = {
  // folder_id -> name. The collection endpoint only sends the id.
  folderNames: ReadonlyMap<number, string>;
  fieldIds: DiscogsFieldIds;
};

// A Discogs item as the same record shape a CSV row produces, so one upsert serves both paths.
// Everything the CSV carries is filled in here, so a collection synced from the API needs no CSV at all.
export const toCollectionRecord = (
  item: DiscogsCollectionItem,
  context: CollectionRecordContext,
): CollectionRecord => {
  const info = item.basic_information;
  return {
    releaseId: info.id,
    catalogNumber: catalogLine(item.basic_information.labels),
    artist: artistLine(item.basic_information.artists),
    title: info.title.trim(),
    label: labelLine(item.basic_information.labels),
    format: formatLine(item.basic_information.formats ?? []),
    // Discogs uses 0 for "year unknown", like the CSV.
    releasedYear: Number.isInteger(info.year) && info.year > 0 ? info.year : null,
    // 0 means the copy is unrated.
    rating: Number.isInteger(item.rating) && item.rating > 0 ? item.rating : null,
    collectionFolder: context.folderNames.get(item.folder_id) ?? null,
    dateAdded: dateAddedOf(item),
    mediaCondition: noteOf(item, context.fieldIds.media),
    sleeveCondition: noteOf(item, context.fieldIds.sleeve),
    collectionNotes: noteOf(item, context.fieldIds.notes),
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
