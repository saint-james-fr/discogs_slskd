import type { LocationQuery, LocationQueryRaw } from "vue-router";

import type { DecadeDto, LetterDto, ListRequest, ScopeDto, SortDto, StatusDto } from "@/shared/ipc";

export const PAGE_SIZE = 100;

/** Everything the library list shows, as it reads in the address: one parameter per filter, defaults left out. */
export type LibraryFilters = {
  scope: ScopeDto | null;
  status: StatusDto | null;
  genre: string | null;
  /** The finer Discogs axis ("House", "IDM"), which is the facet a collector filters by. */
  style: string | null;
  decade: DecadeDto | null;
  letter: LetterDto | null;
  text: string;
  sort: SortDto;
  /** One-based. */
  page: number;
};

/** Still parsed from the address: an old `/library?scope=wantlist` link lands on the scope it asked for. */
const SCOPES = ["collection", "wantlist", "other"] as const satisfies readonly ScopeDto[];
export const STATUSES = [
  "not_hunted",
  "hunting",
  "candidates_found",
  "transferring",
  "complete",
  "nothing_wanted",
  "no_tracks",
] as const satisfies readonly StatusDto[];
export const SORTS = ["artist", "title", "year", "added", "searched"] as const satisfies readonly SortDto[];

export const DEFAULT_FILTERS: LibraryFilters = {
  scope: null,
  status: null,
  genre: null,
  style: null,
  decade: null,
  letter: null,
  text: "",
  sort: "artist",
  page: 1,
};

const single = (value: LocationQuery[string] | undefined): string | null => {
  const first = Array.isArray(value) ? value[0] : value;
  return first ?? null;
};

const oneOf = <T extends string>(values: readonly T[], value: string | null): T | null =>
  values.find((candidate) => candidate === value) ?? null;

export const decadeParam = (decade: DecadeDto): string =>
  decade.kind === "of" ? String(decade.start) : "unknown";

const parseDecade = (value: string | null): DecadeDto | null => {
  if (value === "unknown") {
    return { kind: "unknown" };
  }
  return value !== null && /^\d{3}0$/.test(value) ? { kind: "of", start: Number(value) } : null;
};

export const letterParam = (letter: LetterDto): string => (letter.kind === "alpha" ? letter.letter : "#");

const parseLetter = (value: string | null): LetterDto | null => {
  if (value === "#") {
    return { kind: "other" };
  }
  return value !== null && /^[A-Z]$/.test(value) ? { kind: "alpha", letter: value } : null;
};

/** Reads the address; anything malformed falls back to its default rather than failing the page. */
export const parseLibraryQuery = (query: LocationQuery): LibraryFilters => {
  const page = Number(single(query.page));
  return {
    scope: oneOf(SCOPES, single(query.scope)),
    status: oneOf(STATUSES, single(query.status)),
    genre: single(query.genre) || null,
    style: single(query.style) || null,
    decade: parseDecade(single(query.decade)),
    letter: parseLetter(single(query.letter)),
    text: single(query.q) ?? "",
    sort: oneOf(SORTS, single(query.sort)) ?? DEFAULT_FILTERS.sort,
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
};

export const libraryQuery = (filters: LibraryFilters): LocationQueryRaw => {
  const query: LocationQueryRaw = {};
  if (filters.scope) query.scope = filters.scope;
  if (filters.status) query.status = filters.status;
  if (filters.genre) query.genre = filters.genre;
  if (filters.style) query.style = filters.style;
  if (filters.decade) query.decade = decadeParam(filters.decade);
  if (filters.letter) query.letter = letterParam(filters.letter);
  if (filters.text) query.q = filters.text;
  if (filters.sort !== DEFAULT_FILTERS.sort) query.sort = filters.sort;
  if (filters.page > 1) query.page = String(filters.page);
  return query;
};

export const listRequest = (filters: LibraryFilters): ListRequest => ({
  scope: filters.scope,
  status: filters.status,
  genre: filters.genre,
  style: filters.style,
  decade: filters.decade,
  letter: filters.letter,
  text: filters.text.trim() || null,
  sort: filters.sort,
  offset: (filters.page - 1) * PAGE_SIZE,
  limit: PAGE_SIZE,
});

export const isFiltered = (filters: LibraryFilters) =>
  filters.scope !== null ||
  filters.status !== null ||
  filters.genre !== null ||
  filters.style !== null ||
  filters.decade !== null ||
  filters.letter !== null ||
  filters.text.trim() !== "";
