import { foldText, normalizeForMatch } from "../import/normalize.ts";

export type QueryInput = {
  artistNormalized: string;
  title: string;
};

// Discogs numbers artists that collide ("Caché (2)", "Carthago (2) = Carthago (2)"). The number is not part of the
// name and no peer files it, so it is dropped everywhere a name is folded — not only at the end, where the import
// already strips it.
const withoutDiscogsNumbers = (artist: string): string => artist.replace(/\s*\(\d+\)/g, " ");

// A release title as Discogs writes it, cut before its B side: "Patinete / Sus 4 Jam" is one record, but a search
// for every word only answers peers who hold a rip named the same way. The A side is what people file.
const titlePhrases = (title: string): string[] =>
  title.split(/\s*\/\s*/).map((part) => normalizeForMatch(part)).filter((part) => part !== "");

// A credit line cut before its first collaborator: Discogs joins artists with "&", ",", "=", "feat." and "with".
// The first name is the one peers file the record under.
const COLLABORATOR = /\s*(?:[,&=;+]|\bfeat\.?\b|\bfeaturing\b|\bwith\b)\s*/i;

const artistPhrases = (artist: string): string[] => {
  const whole = normalizeForMatch(withoutDiscogsNumbers(artist));
  const first = normalizeForMatch(withoutDiscogsNumbers(artist).split(COLLABORATOR)[0] ?? "");
  const phrases = [whole, first].filter((phrase) => phrase !== "");
  // "The Buggles" is filed as "Buggles" by half the world.
  const withoutThe = phrases.map((phrase) => phrase.replace(/^the\s+/, "")).filter((phrase) => phrase !== "");
  return [...new Set([...phrases, ...withoutThe])];
};

// Every spelling of the artist a folder may carry: the whole credit line, the first artist, either without "The".
// The first entry is the full line, which is what a query asks for.
export const artistVariants = (artistNormalized: string): string[] => {
  const phrases = artistPhrases(artistNormalized);
  return phrases.length === 0 ? [""] : phrases;
};

// Every spelling of the title a folder or file may carry: each side on its own, then the whole title.
export const titleVariants = (title: string): string[] => {
  const phrases = titlePhrases(title);
  if (phrases.length === 0) return [normalizeForMatch(title)];
  return [...new Set([...phrases, phrases.join(" ")])];
};

// The A side of a title, which is what a record is filed under: "Patinete / Sus 4 Jam" is a Patinete record.
export const aSideOf = (title: string): string => titlePhrases(title)[0] ?? normalizeForMatch(title);

// "Various" compilations are searched by title alone, since the artist is not meaningful.
// The Discogs collision number ("Carthago (2)") is never in a peer's folder name, so it is not searched for either.
export const buildSearchText = (release: QueryInput): string => {
  const artist = normalizeForMatch(withoutDiscogsNumbers(release.artistNormalized));
  const title = normalizeForMatch(release.title);
  return artist === "various" ? title : `${artist} ${title}`.trim();
};

// The words to send to Soulseek, longest first. Every extra word narrows the answer set, and a query with none of
// them left gets nothing: a 10-word "Artist, Featuring X & Y - A Side / B Side" answers far fewer peers than
// "artist a side". The first entry is the full name, so the search only falls back when nothing came back at all.
export const searchTextVariants = (release: QueryInput): string[] => {
  const full = buildSearchText(release);
  const artist = artistVariants(release.artistNormalized);
  const shortArtist = normalizeForMatch(release.artistNormalized) === "various" ? "" : (artist.at(-1) ?? "");
  const shortTitle = aSideOf(release.title);
  const trimmed = `${shortArtist} ${shortTitle}`.trim();
  if (trimmed === "" || trimmed === full) return [full];
  return [full, trimmed];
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
