import type { LocationQuery, LocationQueryRaw } from "vue-router";

import type { DecadeDto, LetterDto, ListRequest, ScopeDto, SortDto, StatusDto } from "@/shared/ipc";

export const PAGE_SIZE = 100;

export type SortDirection = "asc" | "desc";

/** Everything the library list shows, as it reads in the address: one parameter per filter, defaults left out. */
export type LibraryFilters = {
  scope: ScopeDto | null;
  status: StatusDto | null;
  /** Any wanted track is missing, whatever the work is doing. */
  incomplete: boolean;
  genre: string | null;
  /** The finer Discogs axis ("House", "IDM"), which is the facet a collector filters by. */
  style: string | null;
  decade: DecadeDto | null;
  letter: LetterDto | null;
  text: string;
  sort: SortField;
  direction: SortDirection;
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
export const SORTS = ["artist", "title", "year", "added", "searched"] as const;

export type SortField = (typeof SORTS)[number];

/** The two orders every field offers. The UI names them in one select, never as a separate direction button. */
export const SORT_DIRECTIONS = ["asc", "desc"] as const;

/** The direction each field means before the user flips it: names A–Z, dates and searches newest first. */
export const SORT_DEFAULTS: Record<SortField, SortDirection> = {
  artist: "asc",
  title: "asc",
  year: "desc",
  added: "desc",
  searched: "desc",
};

/** The store's reverse key for a field whose direction is not its natural one. */
const REVERSED_SORT: Record<SortField, SortDto> = {
  artist: "artist_desc",
  title: "title_desc",
  year: "year_asc",
  added: "added_asc",
  searched: "searched_asc",
};

/** One select option's value, carrying the field and its direction: `year:desc`. */
export const sortParam = (sort: SortField, direction: SortDirection): string => `${sort}:${direction}`;

/** The inverse for that control; null for a value that is not a real field and direction. */
export const parseSortParam = (value: string): { sort: SortField; direction: SortDirection } | null => {
  const [field, direction] = value.split(":");
  const sort = SORTS.find((candidate) => candidate === field);
  if (sort === undefined || (direction !== "asc" && direction !== "desc")) {
    return null;
  }
  return { sort, direction };
};

export const DEFAULT_FILTERS: LibraryFilters = {
  scope: null,
  status: null,
  incomplete: false,
  genre: null,
  style: null,
  decade: null,
  letter: null,
  text: "",
  sort: "artist",
  direction: "asc",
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
  const sort = oneOf(SORTS, single(query.sort)) ?? DEFAULT_FILTERS.sort;
  const dir = single(query.dir);
  return {
    scope: oneOf(SCOPES, single(query.scope)),
    status: oneOf(STATUSES, single(query.status)),
    incomplete: single(query.incomplete) === "1",
    genre: single(query.genre) || null,
    style: single(query.style) || null,
    decade: parseDecade(single(query.decade)),
    letter: parseLetter(single(query.letter)),
    text: single(query.q) ?? "",
    sort,
    direction: dir === "asc" || dir === "desc" ? dir : SORT_DEFAULTS[sort],
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
};

export const libraryQuery = (filters: LibraryFilters): LocationQueryRaw => {
  const query: LocationQueryRaw = {};
  if (filters.scope) query.scope = filters.scope;
  if (filters.status) query.status = filters.status;
  if (filters.incomplete) query.incomplete = "1";
  if (filters.genre) query.genre = filters.genre;
  if (filters.style) query.style = filters.style;
  if (filters.decade) query.decade = decadeParam(filters.decade);
  if (filters.letter) query.letter = letterParam(filters.letter);
  if (filters.text) query.q = filters.text;
  if (filters.sort !== DEFAULT_FILTERS.sort) query.sort = filters.sort;
  if (filters.direction !== SORT_DEFAULTS[filters.sort]) query.dir = filters.direction;
  if (filters.page > 1) query.page = String(filters.page);
  return query;
};

export const listRequest = (filters: LibraryFilters): ListRequest => ({
  scope: filters.scope,
  status: filters.status,
  incomplete: filters.incomplete,
  genre: filters.genre,
  style: filters.style,
  decade: filters.decade,
  letter: filters.letter,
  text: filters.text.trim() || null,
  sort: filters.direction === SORT_DEFAULTS[filters.sort] ? filters.sort : REVERSED_SORT[filters.sort],
  offset: (filters.page - 1) * PAGE_SIZE,
  limit: PAGE_SIZE,
});

export const isFiltered = (filters: LibraryFilters) =>
  filters.scope !== null ||
  filters.status !== null ||
  filters.incomplete ||
  filters.genre !== null ||
  filters.style !== null ||
  filters.decade !== null ||
  filters.letter !== null ||
  filters.text.trim() !== "";
