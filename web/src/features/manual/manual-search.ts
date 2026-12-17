import type { LocationQuery } from "vue-router";

import { discogsMatchLine } from "@/shared/discogs-match-line";
import type { CatalogDto, SourceCheckDto, SuggestionDto } from "@/shared/ipc";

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
export const emptyFields = (): ManualFields => ({ artist: "", title: "", track: "" });

/** The words sent to Soulseek: every filled field, in order, whitespace collapsed. */
export const wordsOf = (fields: ManualFields): string =>
  [fields.artist, fields.title, fields.track]
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join(" ");

/**
 * Whether a refused download was refused for a file the matcher does not trust (its title or its length), the one
 * refusal the user can overrule. The text is `DownloadBlocked::UnverifiedFile`'s; the core scenario
 * `a_linked_folder_with_the_wrong_lengths_downloads_once_the_user_says_anyway` pins it.
 */
export const isUnverifiedRefusal = (message: string): boolean => message.includes("not a confident match");

/** Whether a search can start: at least one of the three fields says something. */
export const canSearch = (fields: ManualFields): boolean => wordsOf(fields) !== "";

export type ManualDeepLink = { fields: ManualFields; run: boolean };

/** One query value, capped so a pasted address cannot stuff a field. */
const one = (value: LocationQuery[string] | undefined): string => {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw.slice(0, 200) : "";
};

/**
 * The fields a link carries (`?artist=…&track=…&run=1`). A release row's Manual search lands here, and `run` tells
 * the page to start the search instead of only filling the form.
 */
export const deepLinkFromQuery = (query: LocationQuery): ManualDeepLink | null => {
  const fields: ManualFields = {
    artist: one(query.artist).trim(),
    title: one(query.title).trim(),
    track: one(query.track).trim(),
  };
  return canSearch(fields) ? { fields, run: one(query.run) === "1" } : null;
};

/** The same line for a search hit, which carries the format too. */
export const matchLine = discogsMatchLine;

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
