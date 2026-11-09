import type { ReleaseStatus } from "../../src/db/schema.ts";
import { EMPTY_QUERY, toSearch, type ListQuery } from "./query.ts";
import { pathOf } from "./route.ts";

export type StatisticsNavTarget = {
  kind: "library";
  genres?: string[];
  status?: ReleaseStatus | "all";
};

export const statisticsNavHref = (target: StatisticsNavTarget): string => {
  const query: ListQuery = {
    ...EMPTY_QUERY,
    page: 1,
    status: target.status ?? "all",
    genres: target.genres ?? [],
  };
  return `${pathOf("library")}${toSearch(query)}`;
};
