import { beforeEach, describe, expect, it } from "vitest";

import {
  lastListLink,
  listLink,
  rememberedListQuery,
  rememberListQuery,
  resetListMemory,
} from "./list-memory";

beforeEach(() => {
  resetListMemory();
});

describe("list memory", () => {
  it("keeps each list's own filters and sort", () => {
    rememberListQuery("library", { genre: "House", sort: "year" });
    rememberListQuery("wantlist", { style: "Deep House", q: "moody" });

    expect(rememberedListQuery("library")).toMatchObject({ genre: "House", sort: "year" });
    expect(listLink("library")).toMatchObject({
      name: "library",
      query: { genre: "House", sort: "year" },
    });
    expect(listLink("wantlist")).toMatchObject({
      name: "wantlist",
      query: { style: "Deep House", q: "moody" },
    });
  });

  it("remembers the last list for a page that cannot pop history", () => {
    rememberListQuery("library", { genre: "House" });
    rememberListQuery("other", { decade: "1990" });

    expect(lastListLink()).toMatchObject({ name: "other", query: { decade: "1990" } });
  });

  it("returns a plain link once a list has no filters", () => {
    rememberListQuery("library", { genre: "House" });
    rememberListQuery("library", {});

    expect(listLink("library")).toEqual({ name: "library" });
    expect(rememberedListQuery("library")).toEqual({});
  });
});
