import { describe, expect, it } from "vitest";

import {
  huntStageForPath,
  parseHuntStage,
  parseNeedsYouLane,
  parseReleaseCompareId,
  parseReleaseId,
  parseRoute,
  releaseComparePath,
  pathOf,
  pathOfHuntStage,
  pathOfNeedsYouLane,
  preferredCanonicalPath,
  releasePath,
  isSetupPath,
  setupPath,
  type AppView,
} from "../web/src/route.ts";

// "wantlist" is its own page under Library, not a filter on the collection: it round-trips like every other view.
const VIEWS: AppView[] = ["library", "wantlist", "hunt", "needs-you", "handling", "search", "help", "stats", "settings"];

describe("parseRoute", () => {
  it("round-trips every view through its path", () => {
    for (const view of VIEWS) expect(parseRoute(pathOf(view))).toBe(view);
  });

  it("gives the wantlist its own address under the library", () => {
    expect(pathOf("wantlist")).toBe("/wantlist");
    expect(parseRoute("/wantlist")).toBe("wantlist");
    expect(parseRoute("/wantlist/")).toBe("wantlist");
    // Distinct from the collection page, so back and forward treat them as two destinations.
    expect(parseRoute("/")).toBe("library");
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
    // /monitor was diagnostics embedded in Settings; it is its own page now.
    expect(parseRoute("/monitor")).toBe("diagnostics");
    expect(parseRoute("/diagnostics")).toBe("diagnostics");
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

  it("round-trips compare as its own page", () => {
    expect(releaseComparePath(42)).toBe("/release/42/compare");
    expect(parseReleaseCompareId("/release/42/compare")).toBe(42);
    expect(parseRoute("/release/42/compare")).toBeNull();
    expect(parseReleaseId("/release/42/compare")).toBeNull();
  });

  it("keeps compare paths in canonical routing", () => {
    expect(
      preferredCanonicalPath({
        pathname: "/release/12/compare",
        view: "library",
        huntStage: "queue",
        needsYouLane: "contested",
        diagnostics: false,
      }),
    ).toBe("/release/12/compare");
  });
});

describe("hunt stages", () => {
  it("round-trips each hunt stage through its path", () => {
    expect(pathOfHuntStage("queue")).toBe("/hunt/queue");
    expect(pathOfHuntStage("transfers")).toBe("/hunt/transfers");
    expect(parseHuntStage("/hunt/queue")).toBe("queue");
    expect(parseHuntStage("/hunt/transfers")).toBe("transfers");
    expect(parseHuntStage("/hunt/auto")).toBe("auto");
    expect(parseHuntStage("/hunt")).toBe("queue");
    expect(parseRoute("/hunt/transfers")).toBe("hunt");
  });
});

describe("needs-you lanes", () => {
  it("round-trips each inbox lane through its path", () => {
    const lanes = ["library", "contested", "below_floor", "incomplete_album", "search_failed", "download_gave_up"] as const;
    for (const lane of lanes) {
      expect(pathOfNeedsYouLane(lane)).toBe(`/needs-you/${lane}`);
      expect(parseNeedsYouLane(pathOfNeedsYouLane(lane))).toBe(lane);
      expect(parseRoute(pathOfNeedsYouLane(lane))).toBe("needs-you");
    }
  });

  it("rejects handling under needs-you", () => {
    expect(parseNeedsYouLane("/needs-you/handling")).toBeNull();
  });
});

describe("huntStageForPath", () => {
  it("opens transfers for the old downloads URL", () => {
    expect(huntStageForPath("/downloads")).toBe("transfers");
    expect(huntStageForPath("/waiting")).toBe("queue");
    expect(huntStageForPath("/hunt")).toBe("queue");
  });
});

describe("preferredCanonicalPath", () => {
  it("rewrites v1 bookmarks onto current URLs", () => {
    expect(
      preferredCanonicalPath({
        pathname: "/failed",
        view: "needs-you",
        huntStage: "queue",
        needsYouLane: "search_failed",
        diagnostics: false,
      }),
    ).toBe("/needs-you/search_failed");
    expect(
      preferredCanonicalPath({
        pathname: "/waiting",
        view: "hunt",
        huntStage: "queue",
        needsYouLane: "contested",
        diagnostics: false,
      }),
    ).toBe("/hunt/queue");
    expect(
      preferredCanonicalPath({
        pathname: "/downloads",
        view: "hunt",
        huntStage: "transfers",
        needsYouLane: "contested",
        diagnostics: false,
      }),
    ).toBe("/hunt/transfers");
    expect(
      preferredCanonicalPath({
        pathname: "/collection",
        view: "library",
        huntStage: "queue",
        needsYouLane: "contested",
        diagnostics: false,
      }),
    ).toBe("/");
    expect(
      preferredCanonicalPath({
        pathname: "/monitor",
        view: "settings",
        huntStage: "queue",
        needsYouLane: "contested",
        diagnostics: true,
      }),
      // Diagnostics is a real page at /diagnostics now, so a /monitor bookmark is rewritten to it rather than kept.
    ).toBe("/diagnostics");
  });

  it("keeps release review paths untouched", () => {
    expect(
      preferredCanonicalPath({
        pathname: "/release/12",
        view: "library",
        huntStage: "queue",
        needsYouLane: "contested",
        diagnostics: false,
      }),
    ).toBe("/release/12");
  });
});

describe("setup path", () => {
  it("is distinct from the main app routes", () => {
    expect(setupPath()).toBe("/setup");
    expect(isSetupPath("/setup")).toBe(true);
    expect(isSetupPath("/setup/")).toBe(true);
    expect(isSetupPath("/settings")).toBe(false);
    expect(parseRoute("/setup")).toBeNull();
  });
});
