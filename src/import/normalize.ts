// Discogs appends "(n)" to artist names that collide with another artist.
// The number is not part of the name. Only the artist field is affected.
const DISCOGS_SUFFIX = /\s*\(\d+\)$/;

export const stripDiscogsSuffix = (artist: string): string =>
  artist.replace(DISCOGS_SUFFIX, "").trim();

// Folds text for comparison: no accents, lowercase, letters and digits only, single spaces.
// Safe for whole folder paths (does not drop any words).
export const foldText = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

// Featured-artist clauses are dropped from a single artist or title, never from a whole path.
const FEATURED_CLAUSE = /\s+(feat|ft|featuring)\.?\s.*$/i;

export const normalizeForMatch = (text: string): string => foldText(text.replace(FEATURED_CLAUSE, ""));
