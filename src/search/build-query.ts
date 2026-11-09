import { foldText, normalizeForMatch } from "../import/normalize.ts";

export type QueryInput = {
  artistNormalized: string;
  title: string;
};

// "Various" compilations are searched by title alone, since the artist is not meaningful.
export const buildSearchText = (release: QueryInput): string => {
  const artist = normalizeForMatch(release.artistNormalized);
  const title = normalizeForMatch(release.title);
  return artist === "various" ? title : `${artist} ${title}`.trim();
};

// "Artist - Title", the shape Discogs writes a release title in, and the shape most people type.
export const splitArtistTitle = (text: string): { artist: string; title: string } => {
  const match = /^(.+?)\s+[-\u2013\u2014]\s+(.+)$/.exec(text.trim());
  return match === null
    ? { artist: "", title: text.trim() }
    : { artist: (match[1] ?? "").trim(), title: (match[2] ?? "").trim() };
};

// What a typed query is checked against. A manual search sends these exact words to Soulseek, so the answers are
// already constrained by them; the words are what the user meant, whatever Discogs named afterwards. A query with no
// separator names no artist, so only the title is required (see matchCandidate), and there is no catalog number to
// reward: the typed words carry none.
export type QueryBasis = QueryInput & { catalogNumber: string };

export const matchBasisFromQuery = (query: string): QueryBasis => {
  const { artist, title } = splitArtistTitle(query);
  return {
    artistNormalized: artist === "" ? "" : foldText(artist),
    title: title === "" ? query.trim() : title,
    catalogNumber: "",
  };
};