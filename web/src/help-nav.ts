import type { ReleaseStatus } from "../../src/db/schema.ts";
import { EMPTY_QUERY, toSearch, type ListQuery } from "./query.ts";
import { pathOf, pathOfHuntStage, type HuntStage } from "./route.ts";

export type HelpNavTarget =
  | { kind: "library"; status?: ReleaseStatus | "all" }
  | { kind: "hunt"; stage: HuntStage }
  | { kind: "needs-you" }
  | { kind: "handling" }
  | { kind: "search" }
  | { kind: "settings" };

export const helpNavHref = (target: HelpNavTarget): string => {
  switch (target.kind) {
    case "library": {
      const query: ListQuery = { ...EMPTY_QUERY, status: target.status ?? "all", page: 1 };
      return `${pathOf("library")}${toSearch(query)}`;
    }
    case "hunt":
      return pathOfHuntStage(target.stage);
    case "needs-you":
      return pathOf("needs-you");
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
