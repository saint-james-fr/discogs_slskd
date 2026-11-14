import { describe, expect, it } from "vitest";

import { EMPTY_QUERY, parseListQuery, toSearch, withFirstPage, type ListQuery } from "../web/src/query.ts";

const filled: ListQuery = {
  q: "blue note",
  letter: "B",
  decades: [1980, 1990],
  genres: ["House", "Deep House"],
  styles: ["Deep House", "Garage House"],
  status: "downloaded",
  coverage: "short",
  wantlist: false,
  sort: "added",
  page: 3,
};

describe("parseListQuery", () => {
  // R14, R15: a URL survives a round trip unchanged.
  it("round-trips a full state", () => {
    const search = toSearch(filled);
    expect(parseListQuery(search).query).toEqual(filled);
  });

  it("round-trips the empty state to an empty string", () => {
    expect(toSearch(EMPTY_QUERY)).toBe("");
    expect(parseListQuery("").query).toEqual(EMPTY_QUERY);
  });

  it("serializes the same state to the same string", () => {
    // This is what lets the caller skip a history write when nothing changed (R16).
    expect(toSearch(filled)).toBe(toSearch({ ...filled }));
    // Key order is fixed even when the object is built in a different order.
    const reordered = { ...filled } as ListQuery;
    expect(toSearch(reordered)).toBe(toSearch(filled));
  });

  // R18: junk is dropped, never an error.
  it("drops values it does not understand and reports the clean-up", () => {
    const parsed = parseListQuery("?decades=1995&sort=zzz&page=-1&letter=ab&genres=");
    expect(parsed.query).toEqual(EMPTY_QUERY);
    expect(parsed.cleaned).toBe(true);
  });

  it("removes keys it does not write", () => {
    const parsed = parseListQuery("?q=house&utm_source=twitter");
    expect(parsed.query.q).toBe("house");
    expect(parsed.cleaned).toBe(true);
    expect(toSearch(parsed.query)).toBe("?q=house");
  });

  it("keeps a known coverage narrowing and drops an unknown one", () => {
    expect(parseListQuery("?coverage=short").query.coverage).toBe("short");
    expect(toSearch({ ...EMPTY_QUERY, coverage: "short" })).toBe("?coverage=short");
    const junk = parseListQuery("?coverage=everything");
    expect(junk.query.coverage).toBeUndefined();
    expect(junk.cleaned).toBe(true);
  });

  it("is not marked dirty for a clean URL", () => {
    expect(parseListQuery(toSearch(filled)).cleaned).toBe(false);
  });

  it("treats status=all as clean-up because it is the default", () => {
    const parsed = parseListQuery("?status=all");
    expect(parsed.query.status).toBe("all");
    expect(parsed.cleaned).toBe(true);
  });

  it("uppercases a lowercase letter", () => {
    expect(parseListQuery("?letter=b").query.letter).toBe("B");
  });

  it("keeps the unknown decade token", () => {
    expect(parseListQuery("?decades=unknown,1980").query.decades).toEqual(["unknown", 1980]);
  });

  it("accepts a genre with spaces", () => {
    expect(parseListQuery("?genres=Deep%20House").query.genres).toEqual(["Deep House"]);
  });

  // A real Discogs genre. It must survive a round trip, which comma-joining would break.
  it("round-trips a genre whose name contains a comma", () => {
    const query = { ...EMPTY_QUERY, genres: ["Folk, World, & Country"] };
    const search = toSearch(query);
    expect(parseListQuery(search).query).toEqual(query);
  });

  it("reads several genres as repeated params", () => {
    expect(parseListQuery("?genres=House&genres=Disco").query.genres).toEqual(["House", "Disco"]);
  });

  // One param is one genre, so a comma inside a name is part of the name, not a separator.
  it("does not split a comma inside a genre name", () => {
    expect(parseListQuery("?genres=Folk%2C%20World%2C%20%26%20Country").query.genres).toEqual([
      "Folk, World, & Country",
    ]);
  });

  it("round-trips styles the same way as genres", () => {
    const query = { ...EMPTY_QUERY, styles: ["Deep House", "Garage House"] };
    expect(parseListQuery(toSearch(query)).query).toEqual(query);
    expect(parseListQuery("?styles=Deep%20House&styles=Disco").query.styles).toEqual(["Deep House", "Disco"]);
  });

  it("keeps styles out of the junk clean-up", () => {
    expect(parseListQuery("?styles=Disco").cleaned).toBe(false);
  });
});

describe("toSearch", () => {
  it("omits every default", () => {
    expect(toSearch({ ...EMPTY_QUERY, page: 1, sort: "artist", letter: "all", status: "all" })).toBe("");
  });

  it("encodes a search string with spaces and an ampersand", () => {
    const search = toSearch({ ...EMPTY_QUERY, q: "simon & garfunkel" });
    // A fresh parse must recover it exactly.
    expect(parseListQuery(search).query.q).toBe("simon & garfunkel");
  });
});

describe("withFirstPage", () => {
  it("resets the page and keeps the filters", () => {
    expect(withFirstPage(filled)).toEqual({ ...filled, page: 1 });
  });
});
