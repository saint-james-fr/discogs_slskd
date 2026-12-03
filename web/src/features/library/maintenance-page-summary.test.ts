import { describe, expect, it, vi } from "vitest";

import { buildMaintenanceSummaryCells } from "./maintenance-page-summary";

const summary = {
  agree: 10,
  nameWrong: 1,
  tagWrong: 0,
  noTitleTag: 0,
  missingFile: 0,
  unreadable: 0,
};

describe("buildMaintenanceSummaryCells", () => {
  it("counts every maintenance report and links the cell to Scan reports", () => {
    const openReport = vi.fn();
    const cells = buildMaintenanceSummaryCells({
      summary,
      issueCount: 1,
      scanResult: undefined,
      scope: null,
      reportCount: 3,
      openReport,
    });

    const report = cells.find((cell) => cell.label === "Report");
    expect(report).toMatchObject({
      value: 3,
      to: { name: "settings", query: { section: "tools" } },
    });
    expect(report?.links?.map((link) => link.label)).toEqual([".md", ".json"]);

    report?.links?.[0]?.onClick();
    report?.links?.[1]?.onClick();
    expect(openReport).toHaveBeenCalledWith("md");
    expect(openReport).toHaveBeenCalledWith("json");
  });

  it("hides the Report cell when nothing is on disk", () => {
    const cells = buildMaintenanceSummaryCells({
      summary,
      issueCount: 0,
      scanResult: undefined,
      scope: null,
      reportCount: 0,
      openReport: vi.fn(),
    });
    expect(cells.some((cell) => cell.label === "Report")).toBe(false);
  });
});
