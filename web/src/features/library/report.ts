import type { HealthDto, HealthRowDto } from "@/shared/ipc";

/** A pipe would break a markdown table cell, and a track title can contain one. */
const cell = (text: string): string => text.replaceAll("|", "\\|");

const summaryRows = (report: HealthDto): [string, number][] => [
  ["Filed", report.summary.filed],
  ["Agree", report.summary.agree],
  ["Name wrong", report.summary.nameWrong],
  ["Title wrong", report.summary.titleWrong],
  ["Tag wrong", report.summary.tagWrong],
  ["No title tag", report.summary.noTitleTag],
  ["Disagree", report.summary.disagree],
  ["File missing", report.summary.missingFile],
  ["Unreadable", report.summary.unreadable],
];

const findingRow = (row: HealthRowDto): string =>
  `| ${cell(`${row.artist} — ${row.album}`)} | ${cell(row.position)} | ${cell(row.stored)} | ${cell(
    row.tagTitle ?? "—",
  )} | ${cell(row.file)} | ${row.class} |`;

/**
 * The library report, as one file a person reads. Every section names what it found and where; nothing here proposes
 * a fix, because the cleanup pass has its own dry run and its own authorisation.
 */
export const reportMarkdown = (report: HealthDto): string => {
  const lines: string[] = [
    "# Library report",
    "",
    `${report.summary.filed.toLocaleString()} filed tracks, ${report.rows.length.toLocaleString()} need a look.`,
    "",
    "## Summary",
    "",
    "| What | Count |",
    "|---|---|",
    ...summaryRows(report).map(([label, count]) => `| ${label} | ${count.toLocaleString()} |`),
    "",
  ];

  lines.push("## Findings", "");
  if (report.rows.length === 0) {
    lines.push("Every filed file agrees.", "");
  } else {
    lines.push(
      "| Release | Pos | Store title | Tag title | File | Class |",
      "|---|---|---|---|---|---|",
      ...report.rows.map(findingRow),
      "",
    );
  }

  lines.push("## Files the folder holds for missing tracks", "");
  if (report.missingOnDisk.length === 0) {
    lines.push("None.", "");
  } else {
    for (const row of report.missingOnDisk) {
      lines.push(`- ${row.title} — \`${row.path}\``);
    }
    lines.push("");
  }

  lines.push("## Files no track points at", "");
  if (report.untracked.length === 0) {
    lines.push("None.", "");
  } else {
    for (const row of report.untracked) {
      lines.push(`- \`${row.path}\``);
    }
    lines.push("");
  }

  lines.push("## Folders holding more than the index knows", "");
  if (report.extraCopies.length === 0) {
    lines.push("None.", "");
  } else {
    for (const row of report.extraCopies) {
      lines.push(
        `- \`${row.folder}\` — ${String(row.onDisk)} on disk, ${String(row.indexed)} tracked, ${String(row.untracked)} untracked`,
      );
    }
    lines.push("");
  }

  lines.push("## Duplicate copies", "");
  lines.push("Read-only: which copy to keep is the reader's call.", "");
  if (report.duplicates.length === 0) {
    lines.push("No track is filed twice.", "");
  } else {
    for (const group of report.duplicates) {
      const paired = group.creditedVariant ? " (paired by name and length)" : "";
      lines.push(`- ${group.title} — ${String(group.copies)} copies${paired}`);
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
};
