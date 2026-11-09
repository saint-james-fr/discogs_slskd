import { describe, expect, it } from "vitest";

import { huntStageForPath, parseReleaseId, parseRoute, pathOf, releasePath, type AppView } from "../web/src/route.ts";

const VIEWS: AppView[] = ["library", "hunt", "needs-you", "handling", "search", "settings"];

describe("parseRoute", () => {
  it("round-trips every view through its path", () => {
    for (const view of VIEWS) expect(parseRoute(pathOf(view))).toBe(view);
  });

  it("ignores a trailing slash", () => {
    expect(parseRoute("/hunt/")).toBe("hunt");
    expect(parseRoute("/")).toBe("library");
  });

  it("maps legacy v1 paths onto the four destinations", () => {
    expect(parseRoute("/waiting")).toBe("hunt");
    expect(parseRoute("/downloads")).toBe("hunt");
    expect(parseRoute("/failed")).toBe("needs-you");
    expect(parseRoute("/manual")).toBe("search");
    expect(parseRoute("/monitor")).toBe("settings");
  });

  it("returns null for a path that is not a page", () => {
    expect(parseRoute("/nope")).toBeNull();
    expect(parseRoute("/releases/42")).toBeNull();
  });
});

describe("release review route", () => {
  it("round-trips a release id", () => {
    expect(parseReleaseId(releasePath(42))).toBe(42);
    expect(parseRoute(releasePath(42))).toBeNull();
  });
});

describe("huntStageForPath", () => {
  it("opens transfers for the old downloads URL", () => {
    expect(huntStageForPath("/downloads")).toBe("transfers");
    expect(huntStageForPath("/waiting")).toBe("queue");
    expect(huntStageForPath("/hunt")).toBe("queue");
  });
});
