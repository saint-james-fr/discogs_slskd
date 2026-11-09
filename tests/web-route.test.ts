import { describe, expect, it } from "vitest";

import { parseRoute, pathOf, type AppView } from "../web/src/route.ts";

const VIEWS: AppView[] = ["collection", "waiting", "downloads", "failed", "manual", "monitor", "settings"];

describe("parseRoute", () => {
  it("round-trips every view through its path", () => {
    for (const view of VIEWS) expect(parseRoute(pathOf(view))).toBe(view);
  });

  it("ignores a trailing slash", () => {
    expect(parseRoute("/downloads/")).toBe("downloads");
    expect(parseRoute("/")).toBe("collection");
  });

  it("returns null for a path that is not a page", () => {
    expect(parseRoute("/nope")).toBeNull();
    expect(parseRoute("/releases/42")).toBeNull();
  });
});
