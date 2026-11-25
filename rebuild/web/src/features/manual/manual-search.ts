import type { CatalogDto, MatchDto, SourceCheckDto, SuggestionDto } from "@/shared/ipc";

/**
 * The manual search is three fields, not a mode. The artist and the release title name the record; the track field
 * is optional and narrows the search to one file. What is filled in decides what is asked for — there is no separate
 * "release or track" switch for the user to keep in sync with their own input.
 */
export type ManualFields = {
  artist: string;
  title: string;
  track: string;
};

/** release: whole folders. track: one file, even inside an album. */
export type SearchMode = "release" | "track";

export const emptyFields = (): ManualFields => ({ artist: "", title: "", track: "" });

/** The words sent to Soulseek: every filled field, in order, whitespace collapsed. */
export const wordsOf = (fields: ManualFields): string =>
  [fields.artist, fields.title, fields.track]
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join(" ");

/** A track field is what makes the search a track search; nothing else needs choosing. */
export const modeOf = (fields: ManualFields): SearchMode =>
  fields.track.trim() === "" ? "release" : "track";

/** Whether a search can start: at least one of the three fields says something. */
export const canSearch = (fields: ManualFields): boolean => wordsOf(fields) !== "";

/** The same line for a search hit, which carries the format too. */
export const matchLine = (match: MatchDto): string =>
  [match.year === null ? null : String(match.year), match.label, match.catalogNumber, match.format]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");

/** "2005 · Warp · WAP 123": what Discogs knows that the typed words do not. Empty parts are skipped. */
export const catalogLine = (catalog: CatalogDto): string =>
  [catalog.year === null ? null : String(catalog.year), catalog.label, catalog.catalogNumber]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");

/** How much of the linked release a folder holds. `null` when the search had no catalog to compare against. */
export const coverageOf = (
  suggestion: SuggestionDto,
  catalog: CatalogDto | null,
): { covered: number; total: number } | null => {
  const total = catalog?.tracks.length ?? 0;
  if (total === 0) {
    return null;
  }
  const covered = suggestion.covered ?? suggestion.coverage.filter(Boolean).length;
  return { covered, total };
};

/** The size check, said only when it is not clean. A clean source needs no badge. */
export const checkLabel = (check: SourceCheckDto): string | null => {
  switch (check) {
    case "clean":
      return null;
    case "unverified":
      return "Size unchecked";
    case "suspect":
      return "Size suspect";
    default: {
      const unhandled: never = check;
      return unhandled;
    }
  }
};

/** "3:40", or nothing when the peer did not say. */
export const durationText = (seconds: number | null): string => {
  if (seconds === null || seconds <= 0) {
    return "";
  }
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${String(minutes)}:${String(rest).padStart(2, "0")}`;
};
