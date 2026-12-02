import type { MatchDto } from "@/shared/ipc";

/** Year · label · catalog · format for a Discogs hit. Empty parts are skipped. */
export const discogsMatchLine = (match: MatchDto): string =>
  [match.year === null ? null : String(match.year), match.label, match.catalogNumber, match.format]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");
