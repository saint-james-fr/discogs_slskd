// Filter state <-> query string. Kept free of Vue so it can be tested alone, like route.ts.
//
// The page lives in the path (route.ts) and the filters live in the search string. One module owns the second half,
// so reading and writing can never disagree about a key name.

import type { ReleaseStatus } from "../../src/db/schema.ts";
import type { DecadeFilter, SortKey } from "../../src/releases/list-releases.ts";

// The Collection's coverage narrowing. Undefined is "no narrowing"; "short" is albums on disk below their tracklist.
export type CoverageFilter = "short";

export type ListQuery = {
  q: string;
  // "all", or one letter of A-Z, or "#".
  letter: string;
  decades: DecadeFilter[];
  genres: string[];
  styles: string[];
  status: ReleaseStatus | "all";
  // Narrows the list without changing its lane: a filter on the same list, not a destination of its own.
  coverage?: CoverageFilter;
  // The list's scope. It belongs to the page (/ vs /wantlist), not to the query string, so it is not serialized:
  // `buildQuery` reads the route instead. Kept on the type so the list's query object stays one shape.
  wantlist: boolean;
  sort: SortKey;
  page: number;
};

export const EMPTY_QUERY: ListQuery = {
  q: "",
  letter: "all",
  decades: [],
  genres: [],
  styles: [],
  status: "all",
  wantlist: false,
  sort: "artist",
  page: 1,
};

const SORT_VALUES: readonly SortKey[] = ["artist", "title", "year", "added", "in_library", "searched", "updated"];
const DECADE_TOKEN = /^(19|20)\d0$/;
const LETTER_TOKEN = /^([A-Za-z]|#)$/;
const STATUS_TOKEN = /^[a-z_]+$/;

// A page number that would make offset arithmetic unsafe or silly.
const MAX_PAGE = 100_000;

const isSortKey = (value: string): value is SortKey => (SORT_VALUES as readonly string[]).includes(value);

const listOf = (value: string | null): string[] =>
  (value ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token !== "");

export type ParsedQuery = {
  query: ListQuery;
  // True when the input held something that was dropped, so the caller can rewrite the address bar once.
  cleaned: boolean;
};

// Never throws and never returns an error: a value that is not understood is dropped (R18).
export const parseListQuery = (search: string): ParsedQuery => {
  const params = new URLSearchParams(search);
  let cleaned = false;

  const q = params.get("q") ?? "";

  const rawLetter = params.get("letter") ?? "";
  let letter = "all";
  if (rawLetter !== "") {
    if (LETTER_TOKEN.test(rawLetter)) {
      letter = rawLetter.toUpperCase() === rawLetter ? rawLetter : rawLetter.toUpperCase();
    } else {
      cleaned = true;
    }
  }

  const decades: DecadeFilter[] = [];
  for (const token of listOf(params.get("decades"))) {
    if (token === "unknown") {
      decades.push("unknown");
    } else if (DECADE_TOKEN.test(token)) {
      decades.push(Number(token));
    } else {
      cleaned = true;
    }
  }

  const genres: string[] = [];
  // One param is one genre, taken verbatim: a real genre is literally "Folk, World, & Country", so splitting on
  // the comma would turn it into three genres that match nothing.
  for (const raw of params.getAll("genres")) {
    const token = raw.trim();
    if (token === "") continue;
    // Genres are free text from Discogs but short; anything long is junk.
    if (token.length <= 60) {
      genres.push(token);
    } else {
      cleaned = true;
    }
  }

  // Styles are read the same way and for the same reason.
  const styles: string[] = [];
  for (const raw of params.getAll("styles")) {
    const token = raw.trim();
    if (token === "") continue;
    if (token.length <= 60) {
      styles.push(token);
    } else {
      cleaned = true;
    }
  }

  const rawStatus = params.get("status") ?? "";
  let status: ReleaseStatus | "all" = "all";
  if (rawStatus !== "") {
    if (rawStatus === "all") {
      // Written explicitly, which is the same as omitting it.
      cleaned = true;
    } else if (STATUS_TOKEN.test(rawStatus)) {
      status = rawStatus as ReleaseStatus;
    } else {
      cleaned = true;
    }
  }

  const rawCoverage = params.get("coverage") ?? "";
  let coverage: CoverageFilter | undefined;
  if (rawCoverage !== "") {
    if (rawCoverage === "short") {
      coverage = "short";
    } else {
      cleaned = true;
    }
  }

  const rawSort = params.get("sort") ?? "";  let sort: SortKey = "artist";
  if (rawSort !== "") {
    if (isSortKey(rawSort)) {
      sort = rawSort;
    } else {
      cleaned = true;
    }
  }

  const rawPage = params.get("page") ?? "";
  let page = 1;
  if (rawPage !== "") {
    const parsed = Number(rawPage);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_PAGE) {
      page = parsed;
    } else {
      cleaned = true;
    }
  }

  // Any key this app does not write is junk too, so it is removed rather than left to be copied around.
  // "wantlist" is listed so a URL written by the previous scope switch is dropped cleanly rather than kept as junk.
  const known = new Set(["q", "letter", "decades", "genres", "styles", "status", "coverage", "sort", "page"]);
  for (const key of params.keys()) {
    if (!known.has(key)) cleaned = true;
  }

  return {
    query: {
      q,
      letter,
      decades,
      genres,
      styles,
      status,
      ...(coverage !== undefined ? { coverage } : {}),
      // The scope is the page, never the query string.
      wantlist: false,
      sort,
      page,
    },
    cleaned,
  };
};

// Defaults are omitted, so the common case is a clean path with no "?".
// Key order is fixed, so an unchanged state always serializes to the same string (R16).
export const toSearch = (query: ListQuery): string => {
  const params = new URLSearchParams();
  if (query.q !== "") params.set("q", query.q);
  if (query.letter !== "all") params.set("letter", query.letter);
  if (query.decades.length > 0) params.set("decades", query.decades.join(","));
  // Repeated, not comma-joined: real genre and style names contain commas ("Folk, World, & Country").
  for (const genre of query.genres) params.append("genres", genre);
  for (const style of query.styles) params.append("styles", style);
  if (query.status !== "all") params.set("status", query.status);
  if (query.coverage !== undefined) params.set("coverage", query.coverage);
  if (query.sort !== "artist") params.set("sort", query.sort);
  if (query.page > 1) params.set("page", String(query.page));
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
};

// Same filters, page reset. Used when a filter changes: page 4 of the old list means nothing in the new one.
export const withFirstPage = (query: ListQuery): ListQuery => ({ ...query, page: 1 });

// Statuses of a Collection tab. "All" is every status except no_good_match, which has its own page.
const collectionStatusesOf = (status: ReleaseStatus | "all"): ReleaseStatus[] | ReleaseStatus | undefined => {
  if (status === "all") return undefined;
  return status;
};
