import { normalizeForMatch } from "../import/normalize.ts";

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
