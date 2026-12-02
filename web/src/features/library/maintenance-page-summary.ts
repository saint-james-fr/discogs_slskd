import type { MaintenanceDto } from "@/shared/ipc";
import type { SummaryCell } from "@/shared/ui/UiSummaryStrip.vue";

import { queryForMaintenanceLane } from "./maintenance-lanes";

type SummaryCounts = {
  agree: number;
  nameWrong: number;
  tagWrong: number;
  noTitleTag: number;
  missingFile: number;
  unreadable: number;
};

export const adjustSummaryForSettled = <T extends SummaryCounts>(
  base: T,
  settled: Record<string, number>,
): T => {
  const gone = (cls: string) => settled[cls] ?? 0;
  return {
    ...base,
    agree:
      base.agree +
      gone("name_wrong") +
      gone("tag_wrong") +
      gone("no_title_tag") +
      gone("title_wrong") +
      gone("disagree") +
      gone("missing_file") +
      gone("unreadable"),
    nameWrong: base.nameWrong - gone("name_wrong"),
    tagWrong: base.tagWrong - gone("tag_wrong"),
    noTitleTag: base.noTitleTag - gone("no_title_tag"),
    missingFile: base.missingFile - gone("missing_file"),
    unreadable: base.unreadable - gone("unreadable"),
  };
};

export const buildMaintenanceSummaryCells = (args: {
  summary: SummaryCounts;
  issueCount: number;
  scanResult: MaintenanceDto | undefined;
  scope: number | null;
  openReport: () => void;
}): SummaryCell[] => {
  const cells: SummaryCell[] = [
    {
      label: "To fix",
      value: args.issueCount,
      icon: "alert",
      tone: args.issueCount > 0 ? "bad" : "ok",
    },
    { label: "Agree", value: args.summary.agree, icon: "check" },
  ];
  const bulk = args.scanResult;
  if (bulk !== undefined && bulk.tagChanges + bulk.deletions > 0) {
    cells.push({
      label: "Bulk",
      value: bulk.tagChanges + bulk.deletions,
      icon: "music",
      to: { name: "library-maintenance", query: queryForMaintenanceLane("plan", args.scope) },
    });
  }
  const session = args.scanResult;
  if (session?.reportPath && session.jsonPath) {
    cells.push({
      label: "Report",
      value: 1,
      icon: "save",
      linkLabel: "Open summary",
      onLinkClick: () => {
        args.openReport();
      },
    });
  }
  return cells;
};
