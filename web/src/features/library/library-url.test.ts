import { expect, it } from "vitest";

import {
  DEFAULT_FILTERS,
  type LibraryFilters,
  libraryQuery,
  listRequest,
  parseLibraryQuery,
  parseSortParam,
  SORTS,
  sortParam,
} from "./library-url";

it("round-trips every filter through the address", () => {
  const filters: LibraryFilters = {
    scope: "wantlist",
    status: "hunting",
    incomplete: false,
    genre: "Funk / Soul",
    style: "Soul",
    decade: { kind: "of", start: 1990 },
    letter: { kind: "alpha", letter: "B" },
    text: "tender buttons",
    sort: "year",
    direction: "desc",
    page: 3,
  };

  const query = libraryQuery(filters);
  const asRead = Object.fromEntries(Object.entries(query).map(([key, value]) => [key, String(value)]));

  expect(parseLibraryQuery(asRead)).toEqual(filters);
});

it("leaves defaults out of the address", () => {
  expect(libraryQuery(DEFAULT_FILTERS)).toEqual({});
  expect(parseLibraryQuery({})).toEqual(DEFAULT_FILTERS);
});

it("spells the unknown decade and non-letters", () => {
  const filters = { ...DEFAULT_FILTERS, decade: { kind: "unknown" }, letter: { kind: "other" } } as const;

  expect(libraryQuery(filters)).toEqual({ decade: "unknown", letter: "#" });
  expect(parseLibraryQuery({ decade: "unknown", letter: "#" })).toEqual(filters);
});

it("ignores what it can't read instead of failing the page", () => {
  expect(
    parseLibraryQuery({
      scope: "everything",
      status: "lost",
      decade: "1995",
      letter: "ab",
      sort: "x",
      page: "-2",
    }),
  ).toEqual(DEFAULT_FILTERS);
});

it("keeps an explicit direction out of the address when it is the field's natural one", () => {
  const oldestFirst = { ...DEFAULT_FILTERS, sort: "year", direction: "asc" } as const;

  expect(libraryQuery(oldestFirst)).toEqual({ sort: "year", dir: "asc" });
  expect(parseLibraryQuery({ sort: "year", dir: "asc" })).toEqual(oldestFirst);
  expect(listRequest(oldestFirst).sort).toBe("year_asc");
});

it("carries the Incomplete tab as a filter, not a status", () => {
  const filters = { ...DEFAULT_FILTERS, incomplete: true } as const;

  expect(libraryQuery(filters)).toEqual({ incomplete: "1" });
  expect(parseLibraryQuery({ incomplete: "1" })).toEqual(filters);
  expect(listRequest(filters).incomplete).toBe(true);
  expect(listRequest(filters).status).toBeNull();
});

it("turns the page number into an offset and blank text into no search", () => {
  const request = listRequest({ ...DEFAULT_FILTERS, page: 2, text: "   " });

  expect(request.offset).toBe(100);
  expect(request.limit).toBe(100);
  expect(request.text).toBeNull();
});

it("offers the two reference sort keys the store already has columns for", () => {
  // "Last searched" is how you find what the app gave up on; "added" is the Discogs date, not the filing date.
  expect(SORTS).toContain("added");
  expect(SORTS).toContain("searched");
});

it("maps Last finished to the store's finished keys in both directions", () => {
  const newest = { ...DEFAULT_FILTERS, sort: "finished", direction: "desc" } as const;
  const oldest = { ...DEFAULT_FILTERS, sort: "finished", direction: "asc" } as const;

  expect(SORTS).toContain("finished");
  expect(listRequest(newest).sort).toBe("finished");
  expect(listRequest(oldest).sort).toBe("finished_asc");
  expect(libraryQuery(oldest)).toEqual({ sort: "finished", dir: "asc" });
  expect(parseLibraryQuery({ sort: "finished", dir: "asc" })).toEqual(oldest);
});

it("encodes field and direction as one order value and rejects anything else", () => {
  expect(sortParam("year", "asc")).toBe("year:asc");
  expect(parseSortParam("year:asc")).toEqual({ sort: "year", direction: "asc" });
  expect(parseSortParam("year:sideways")).toBeNull();
  expect(parseSortParam("mood:asc")).toBeNull();
  expect(parseSortParam("year")).toBeNull();
});
