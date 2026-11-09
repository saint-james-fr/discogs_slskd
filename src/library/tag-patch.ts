import type { Track } from "@akabeko/music-metadata-editor";

// Values Soulseek and players often leave in place; treat as empty for fill-empty tagging.
const PLACEHOLDER_VALUES = new Set(["unknown", "n/a", "na", "tbd", "-", "untitled", "unknown artist", "various"]);

export const isTagEmpty = (value: string | undefined): boolean => {
  if (value === undefined) return true;
  const trimmed = value.trim();
  if (trimmed === "") return true;
  return PLACEHOLDER_VALUES.has(trimmed.toLowerCase());
};

export const isNumberTagEmpty = (value: number | undefined): boolean => value === undefined || Number.isNaN(value) || value <= 0;

export type LogicalTagPatch = {
  title?: string;
  artist?: string;
  album?: string;
  albumArtist?: string;
  genre?: string;
  year?: number;
  publisher?: string;
  productId?: string;
  comment?: string;
  trackNumber?: number;
};

const fillString = (current: string | undefined, next: string | undefined): string | undefined =>
  isTagEmpty(current) && next !== undefined && next.trim() !== "" ? next.trim() : undefined;

const fillNumber = (current: number | undefined, next: number | undefined): number | undefined =>
  isNumberTagEmpty(current) && next !== undefined && !isNumberTagEmpty(next) ? next : undefined;

// MME keeps fields when the merged tag omits them (undefined). Returns whether anything would change.
export const mergeFillEmpty = (loaded: Track, patch: LogicalTagPatch): { track: Track; changed: boolean } => {
  const tag = loaded.tag;
  const next = {
    ...tag,
    ...(fillString(tag.title, patch.title) !== undefined ? { title: fillString(tag.title, patch.title) } : {}),
    ...(fillString(tag.artist, patch.artist) !== undefined ? { artist: fillString(tag.artist, patch.artist) } : {}),
    ...(fillString(tag.album, patch.album) !== undefined ? { album: fillString(tag.album, patch.album) } : {}),
    ...(fillString(tag.albumArtist, patch.albumArtist) !== undefined
      ? { albumArtist: fillString(tag.albumArtist, patch.albumArtist) }
      : {}),
    ...(fillString(tag.genre, patch.genre) !== undefined ? { genre: fillString(tag.genre, patch.genre) } : {}),
    ...(fillNumber(tag.year, patch.year) !== undefined ? { year: fillNumber(tag.year, patch.year) } : {}),
    ...(fillString(tag.publisher, patch.publisher) !== undefined
      ? { publisher: fillString(tag.publisher, patch.publisher) }
      : {}),
    ...(fillString(tag.productId, patch.productId) !== undefined
      ? { productId: fillString(tag.productId, patch.productId) }
      : {}),
    ...(fillString(tag.comment, patch.comment) !== undefined ? { comment: fillString(tag.comment, patch.comment) } : {}),
    ...(fillNumber(tag.trackNumber, patch.trackNumber) !== undefined
      ? { trackNumber: fillNumber(tag.trackNumber, patch.trackNumber) }
      : {}),
  };
  const changed =
    next.title !== tag.title ||
    next.artist !== tag.artist ||
    next.album !== tag.album ||
    next.albumArtist !== tag.albumArtist ||
    next.genre !== tag.genre ||
    next.year !== tag.year ||
    next.publisher !== tag.publisher ||
    next.productId !== tag.productId ||
    next.comment !== tag.comment ||
    next.trackNumber !== tag.trackNumber;
  return { track: { ...loaded, tag: next }, changed };
};

export const genreLabelOf = (genresJson: string | null): string | undefined => {
  if (genresJson === null || genresJson.trim() === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(genresJson);
    if (!Array.isArray(parsed)) return undefined;
    const parts = parsed.filter((value): value is string => typeof value === "string" && value.trim() !== "");
    return parts.length === 0 ? undefined : parts.join("; ");
  } catch {
    return undefined;
  }
};

export const trackNumberOf = (position: string): number | undefined => {
  const match = position.match(/(\d+)/);
  if (match === null) return undefined;
  const value = Number.parseInt(match[1] ?? "", 10);
  return Number.isNaN(value) || value <= 0 ? undefined : value;
};
