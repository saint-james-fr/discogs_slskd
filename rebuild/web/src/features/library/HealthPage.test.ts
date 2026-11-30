import { screen, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, onboarded, renderApp } from "@/app/testing";
import type { BatchRowDto } from "@/shared/ipc";

const health = () => ({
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
    {
      release: 1,
      artist: "Artist",
      album: "Album",
      position: "A2",
      stored: "Paper Girl",
      tagTitle: "Another Title",
      tagTrack: "A2",
      file: "Paper Girl.flac",
      path: "/lib/Album/Paper Girl.flac",
      class: "tag_wrong",
    },
  ],
  missingOnDisk: [{ release: 1, position: "A3", title: "Three", path: "/lib/Album/03 Three.flac" }],
  untracked: [{ release: 1, folder: "/lib/Album", path: "/lib/Album/extra.flac" }],
  extraCopies: [{ release: 1, folder: "/lib/Album", indexed: 3, onDisk: 10, untracked: 7 }],
  duplicates: [{ release: 1, title: "Paper Girl", copies: 2, creditedVariant: false }],
  deleteLogPath: "/tmp/library-deletes.tsv",
});

it("scans, then renames a name and writes a tag", async () => {
  const libraryHealth = vi.fn(() => health());
  const renameTrack = vi.fn(() => "/lib/Album/Paper Girl.flac");
  const writeTrackTags = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, libraryHealth, renameTrack, writeTrackTags });
  await renderApp("/library/health");

  expect(libraryHealth).not.toHaveBeenCalled();
  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  expect(await screen.findByRole("table", { name: "Findings" })).toBeTruthy();
  expect(screen.getByText("Name wrong")).toBeTruthy();
  expect(screen.getByText("Old Name.flac")).toBeTruthy();
  // Duplicates are listed here, read-only: the reader decides which copy to keep.
  const copies = await screen.findByRole("list", { name: "Duplicate copies" });
  expect(within(copies).getByText("Paper Girl")).toBeTruthy();
  expect(copies.textContent).toContain("2 copies");

  await userEvent.click(screen.getByRole("button", { name: "Rename" }));
  expect(renameTrack).toHaveBeenCalledWith({ release: 1, position: "A1" });
  expect(screen.queryByText("Old Name.flac")).toBeNull();
  // A fixed row leaves the page in place: one scan, not one scan per fix.
  expect(libraryHealth).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByRole("button", { name: "Write tag" }));
  expect(writeTrackTags).toHaveBeenCalledWith({ release: 1, position: "A2" });
  expect(screen.queryByRole("table", { name: "Findings" })).toBeNull();
  expect(libraryHealth).toHaveBeenCalledTimes(1);
});

it("scans one release when the release page links here, and widens on request", async () => {
  const libraryHealth = vi.fn(() => health());
  mockApp({ getSettings: () => onboarded, libraryHealth });
  await renderApp("/library/health?release=1");

  // No click: the route asked for one release, so the scan runs on arrival.
  expect(libraryHealth).toHaveBeenCalledWith({ release: 1 });
  expect(await screen.findByRole("table", { name: "Findings" })).toBeTruthy();
  expect(screen.getByText(/Showing one release/)).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Scan the library" }));
  expect(libraryHealth).toHaveBeenLastCalledWith({ release: null });
});

it("renames every name mismatch in one go, and never rescans for it", async () => {
  const libraryHealth = vi.fn(() => health());
  const renameTracks = vi.fn((args: { rows: BatchRowDto[] }) => ({
    done: args.rows.map((row) => ({
      release: row.release,
      position: row.position,
      path: "/lib/Album/Paper Girl.flac",
    })),
    failed: [],
    logError: null,
  }));
  vi.spyOn(window, "confirm").mockReturnValue(true);
  mockApp({ getSettings: () => onboarded, libraryHealth, renameTracks });
  await renderApp("/library/health");

  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  await screen.findByRole("table", { name: "Findings" });
  await userEvent.click(screen.getByRole("button", { name: "Rename all 1 file" }));

  expect(renameTracks).toHaveBeenCalledWith({
    rows: [{ release: 1, position: "A1", path: "/lib/Album/Old Name.flac" }],
  });
  expect(screen.queryByText("Old Name.flac")).toBeNull();
  expect(libraryHealth).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/Renamed 1 file/)).toBeTruthy();
});

it("saves the report it is showing, as markdown and json", async () => {
  const libraryHealth = vi.fn(() => health());
  const saveLibraryReport = vi.fn<
    (input: { markdown: string; json: string }) => { markdown: string; json: string }
  >(() => ({
    markdown: "/data/library-report.md",
    json: "/data/library-report.json",
  }));
  mockApp({ getSettings: () => onboarded, libraryHealth, saveLibraryReport });
  await renderApp("/library/health");

  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  await screen.findByRole("table", { name: "Findings" });
  await userEvent.click(screen.getByRole("button", { name: "Save report" }));

  expect(saveLibraryReport).toHaveBeenCalledTimes(1);
  const saved = saveLibraryReport.mock.calls[0]?.[0];
  expect(saved?.markdown).toContain("# Library report");
  expect(saved?.json).toContain('"summary"');
  expect(await screen.findByText(/Saved \/data\/library-report\.md/)).toBeTruthy();
});

it("files a missing-on-disk file and deletes an untracked one", async () => {
  const libraryHealth = vi.fn(() => health());
  const fileLocalFile = vi.fn(() => null);
  const deleteUntracked = vi.fn(() => null);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  mockApp({ getSettings: () => onboarded, libraryHealth, fileLocalFile, deleteUntracked });
  await renderApp("/library/health");

  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  await userEvent.click(await screen.findByRole("button", { name: "File it" }));
  expect(fileLocalFile).toHaveBeenCalledWith({
    release: 1,
    position: "A3",
    path: "/lib/Album/03 Three.flac",
  });

  await userEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(deleteUntracked).toHaveBeenCalledWith({ path: "/lib/Album/extra.flac" });
});

it("checks the tracklist against Discogs and refreshes it", async () => {
  const libraryHealth = vi.fn(() => health());
  const checkTracklist = vi.fn(() => ({
    stored: 12,
    discogs: 6,
    positionsMatch: false,
    titlesMatch: false,
    onlyInStore: ["1", "3", "5"],
    onlyOnDiscogs: ["A1", "A2", "A3"],
  }));
  const refreshTracklist = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, libraryHealth, checkTracklist, refreshTracklist });
  await renderApp("/library/health");

  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  await userEvent.click(await screen.findByRole("button", { name: "Check tracklist" }));
  expect(await screen.findByText(/Store 12 · Discogs 6/)).toBeTruthy();
  expect(checkTracklist).toHaveBeenCalledWith({ release: 1 });

  await userEvent.click(screen.getByRole("button", { name: "Refresh tracklist" }));
  expect(refreshTracklist).toHaveBeenCalledWith({ release: 1 });
});
