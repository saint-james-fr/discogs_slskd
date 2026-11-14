import type { ReleaseStatus } from "../../src/db/schema.ts";
import type { InboxLane } from "../../src/releases/inbox-lanes.ts";
import { EMPTY_QUERY, toSearch, type ListQuery } from "./query.ts";
import { pathOf, pathOfHuntStage, pathOfNeedsYouLane, type HuntStage } from "./route.ts";

export type HelpNavTarget =
  | { kind: "library"; status?: ReleaseStatus | "all" }
  // The wantlist is its own page (/wantlist), so the scope is in the path and only the tab travels in the query.
  | { kind: "wantlist"; status?: ReleaseStatus | "all" }
  | { kind: "hunt"; stage: HuntStage }
  | { kind: "needs-you"; lane?: InboxLane }
  | { kind: "handling" }
  | { kind: "search" }
  | { kind: "settings" };

export const helpNavHref = (target: HelpNavTarget): string => {
  switch (target.kind) {
    case "library": {
      const query: ListQuery = { ...EMPTY_QUERY, status: target.status ?? "all", page: 1 };
      return `${pathOf("library")}${toSearch(query)}`;
    }
    case "wantlist": {
      const query: ListQuery = { ...EMPTY_QUERY, status: target.status ?? "all", wantlist: true, page: 1 };
      return `${pathOf("wantlist")}${toSearch(query)}`;
    }
    case "hunt":
      return pathOfHuntStage(target.stage);
    case "needs-you":
      return target.lane === undefined ? pathOf("needs-you") : pathOfNeedsYouLane(target.lane);
    case "handling":
      return pathOf("handling");
    case "search":
      return pathOf("search");
    case "settings":
      return pathOf("settings");
    default: {
      const _never: never = target;
      return pathOf("library");
    }
  }
};
