import { expect, it } from "vitest";

import type { HealthDto } from "@/shared/ipc";

import { reportMarkdown } from "./report";

const report = (overrides: Partial<HealthDto> = {}): HealthDto => ({
  summary: {
    filed: 10,
    agree: 8,
    nameWrong: 1,
    titleWrong: 0,
    tagWrong: 1,
    noTitleTag: 0,
    disagree: 0,
    missingFile: 0,
    unreadable: 0,
  },
  rows: [
    {
      release: 1,
      artist: "Artist",
      album: "Album",
      position: "A1",
      stored: "Paper Girl",
      tagTitle: "Paper Girl",
      tagTrack: "A1",
      file: "Old Name.flac",
      path: "/lib/Album/Old Name.flac",
      class: "name_wrong",
    },
  ],
  missingOnDisk: [{ release: 1, position: "A3", title: "Three", path: "/lib/Album/03 Three.flac" }],
  untracked: [{ release: 1, folder: "/lib/Album", path: "/lib/Album/extra.flac" }],
  extraCopies: [
    {
      release: 1,
      folder: "/lib/Album",
      indexed: 3,
      onDisk: 10,
      untracked: 7,
      untrackedPaths: ["/lib/Album/extra.flac"],
    },
  ],
  duplicates: [
    {
      release: 1,
      title: "Paper Girl",
      copies: 2,
      creditedVariant: false,
      copyPaths: [],
    },
  ],
  orphanFolders: [],
  deleteLogPath: "/tmp/library-deletes.tsv",
  renameLogPath: "/tmp/library-renames.tsv",
  thumbs: [],
  ...overrides,
});

it("writes every section the scan found, with what is wrong and where", () => {
  const md = reportMarkdown(report());

  expect(md).toContain("# Library report");
  expect(md).toContain("10 filed tracks, 1 need a look");
  expect(md).toContain("| Name wrong | 1 |");
  expect(md).toContain("Old Name.flac");
  expect(md).toContain("/lib/Album/03 Three.flac");
  expect(md).toContain("/lib/Album/extra.flac");
  expect(md).toContain("10 on disk, 3 tracked, 7 untracked");
  expect(md).toContain("Paper Girl — 2 copies");
});

it("says so when a section is empty instead of leaving a silent gap", () => {
  const md = reportMarkdown(
    report({
      rows: [],
      missingOnDisk: [],
      untracked: [],
      extraCopies: [],
      duplicates: [],
      orphanFolders: [],
    }),
  );

  expect(md).toContain("Every filed file agrees.");
  expect(md).toContain("## Files no track points at\n\nNone.");
  expect(md).toContain("No track is filed twice.");
});

it("escapes a pipe so a table cell stays one cell", () => {
  const base = report();
  const row = base.rows[0];
  if (row === undefined) {
    throw new Error("the fixture has one finding");
  }

  const md = reportMarkdown(report({ rows: [{ ...row, stored: "Rock | Roll" }] }));

  expect(md).toContain("Rock \\| Roll");
});
