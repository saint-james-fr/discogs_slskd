import { describe, expect, it } from "vitest";

import {
  huntStageForPath,
  parseHuntStage,
  parseNeedsYouLane,
  parseReleaseId,
  parseRoute,
  pathOf,
  pathOfHuntStage,
  pathOfNeedsYouLane,
  releasePath,
  type AppView,
} from "../web/src/route.ts";

const VIEWS: AppView[] = ["library", "hunt", "needs-you", "handling", "search", "help", "settings"];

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

describe("hunt stages", () => {
  it("round-trips each hunt stage through its path", () => {
    expect(pathOfHuntStage("queue")).toBe("/hunt/queue");
    expect(pathOfHuntStage("transfers")).toBe("/hunt/transfers");
    expect(parseHuntStage("/hunt/queue")).toBe("queue");
    expect(parseHuntStage("/hunt/transfers")).toBe("transfers");
    expect(parseHuntStage("/hunt")).toBe("queue");
    expect(parseRoute("/hunt/transfers")).toBe("hunt");
  });
});

describe("needs-you lanes", () => {
  it("round-trips each inbox lane through its path", () => {
    const lanes = ["library", "contested", "below_floor", "search_failed", "download_gave_up"] as const;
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
