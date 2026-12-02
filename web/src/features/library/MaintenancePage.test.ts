import { screen, waitFor, within } from "@testing-library/vue";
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
      copyPaths: [
        { position: "A1", path: "/lib/Album/a.flac" },
        { position: "A1", path: "/lib/Album/b.flac" },
      ],
    },
  ],
  orphanFolders: [],
  deleteLogPath: "/tmp/library-deletes.tsv",
});

const maintenance = () => ({
  health: health(),
  tagChanges: 0,
  deletions: 0,
  reportPath: "/data/maintenance.md",
  jsonPath: "/data/maintenance.json",
  canceled: false,
});

const openLane = async (name: string | RegExp) => {
  await userEvent.click(await screen.findByRole("link", { name }));
};

it("hydrates from the latest maintenance report without scanning", async () => {
  const loadLibraryMaintenance = vi.fn(() => maintenance());
  const libraryMaintenance = vi.fn(() => maintenance());
  const listLibraryReports = vi.fn(() => [
    {
      id: "maintenance-1",
      kind: "maintenance",
      at: 1,
      markdown: "/data/maintenance.md",
      json: "/data/maintenance.json",
      markdownBytes: 10,
      jsonBytes: 10,
    },
  ]);
  mockApp({ getSettings: () => onboarded, loadLibraryMaintenance, libraryMaintenance, listLibraryReports });
  await renderApp("/library/maintenance");

  await openLane(/Names & tags/);
  expect(loadLibraryMaintenance).toHaveBeenCalledWith({ jsonPath: null });
  expect(libraryMaintenance).not.toHaveBeenCalled();
});

it("stop scan calls cancelCleanup and keeps the hydrated session", async () => {
  const prior = maintenance();
  let resolveScan: ((value: ReturnType<typeof maintenance>) => void) | undefined;
  const libraryMaintenance = vi.fn(
    () =>
      new Promise<ReturnType<typeof maintenance>>((resolve) => {
        resolveScan = resolve;
      }),
  );
  const cancelCleanup = vi.fn();
  const loadLibraryMaintenance = vi.fn(() => prior);
  const listLibraryReports = vi.fn(() => [
    {
      id: "maintenance-1",
      kind: "maintenance",
      at: 1,
      markdown: "/data/maintenance.md",
      json: "/data/maintenance.json",
      markdownBytes: 10,
      jsonBytes: 10,
    },
  ]);
  mockApp({
    getSettings: () => onboarded,
    loadLibraryMaintenance,
    libraryMaintenance,
    listLibraryReports,
    cancelCleanup,
  });
  await renderApp("/library/maintenance");
  await openLane(/Names & tags/);

  await userEvent.click(await screen.findByRole("button", { name: "Scan again" }));
  await userEvent.click(await screen.findByRole("button", { name: "Stop" }));
  expect(cancelCleanup).toHaveBeenCalled();

  resolveScan?.({ ...prior, canceled: true });
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });
  expect(await screen.findByRole("table", { name: /Name and tag fixes/ })).toBeTruthy();
  expect(screen.getByText("Old Name.flac")).toBeTruthy();
});

it("scans, then renames a name and writes a tag", async () => {
  const libraryMaintenance = vi.fn(() => maintenance());
  const renameTrack = vi.fn(() => "/lib/Album/Paper Girl.flac");
  const writeTrackTags = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, libraryMaintenance, renameTrack, writeTrackTags });
  await renderApp("/library/maintenance");

  expect(libraryMaintenance).not.toHaveBeenCalled();
  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  await openLane(/Names & tags/);
  const findings = await screen.findByRole("table", { name: /Name and tag fixes/ });
  expect(within(findings).getByText("Name Wrong")).toBeTruthy();
  expect(within(findings).getByText("Old Name.flac")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Rename" }));
  expect(renameTrack).toHaveBeenCalledWith({ release: 1, position: "A1" });
  expect(screen.queryByText("Old Name.flac")).toBeNull();
  expect(libraryMaintenance).toHaveBeenCalledTimes(1);

  await userEvent.click(await screen.findByRole("button", { name: "Write tag" }));
  expect(writeTrackTags).toHaveBeenCalledWith({ release: 1, position: "A2" });
  expect(screen.queryByRole("table", { name: /Name and tag fixes/ })).toBeNull();
  expect(libraryMaintenance).toHaveBeenCalledTimes(1);

  await openLane(/Duplicates/);
  const copies = await screen.findByRole("list", { name: /Duplicate copies/ });
  expect(within(copies).getByText("Paper Girl")).toBeTruthy();
  expect(copies.textContent).toContain("2 copies");
});

it("scoped route scans on mount and does not full-hub hydrate", async () => {
  const loadLibraryMaintenance = vi.fn(() => maintenance());
  const libraryMaintenance = vi.fn(() => maintenance());
  mockApp({ getSettings: () => onboarded, loadLibraryMaintenance, libraryMaintenance });
  await renderApp("/library/maintenance?release=1");

  expect(libraryMaintenance).toHaveBeenCalledWith({ release: 1 });
  expect(loadLibraryMaintenance).not.toHaveBeenCalled();
});

it("scans one release when the release page links here, and widens on request", async () => {
  const libraryMaintenance = vi.fn(() => maintenance());
  mockApp({ getSettings: () => onboarded, libraryMaintenance });
  await renderApp("/library/maintenance?release=1");

  expect(libraryMaintenance).toHaveBeenCalledWith({ release: 1 });
  await openLane(/Names & tags/);
  expect(await screen.findByRole("table", { name: /Name and tag fixes/ })).toBeTruthy();
  expect(screen.getByText(/Showing one release/)).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Scan the library" }));
  expect(libraryMaintenance).toHaveBeenLastCalledWith({ release: null });
});

it("renames every name mismatch in one go, and never rescans for it", async () => {
  const libraryMaintenance = vi.fn(() => maintenance());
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
  mockApp({ getSettings: () => onboarded, libraryMaintenance, renameTracks });
  await renderApp("/library/maintenance");

  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  await openLane(/Names & tags/);
  await screen.findByRole("table", { name: /Name and tag fixes/ });
  await userEvent.click(screen.getByRole("button", { name: "Rename all 1 file" }));

  expect(renameTracks).toHaveBeenCalledWith({
    rows: [{ release: 1, position: "A1", path: "/lib/Album/Old Name.flac" }],
  });
  expect(screen.queryByText("Old Name.flac")).toBeNull();
  expect(libraryMaintenance).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/Renamed 1 file/)).toBeTruthy();
});

it("clears a broken filed path and removes the row without rescanning", async () => {
  const broken = {
    release: 1,
    artist: "Artist",
    album: "Album",
    position: "A2",
    stored: "Ghost",
    tagTitle: "",
    tagTrack: "A2",
    file: "Ghost.flac",
    path: "/lib/Album/Ghost.flac",
    class: "missing_file",
  };
  const libraryMaintenance = vi.fn(() => ({
    ...maintenance(),
    health: {
      ...health(),
      summary: { ...health().summary, missingFile: 1 },
      rows: [...health().rows, broken],
    },
  }));
  const clearStaleFiled = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, libraryMaintenance, clearStaleFiled });
  await renderApp("/library/maintenance");

  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  await openLane(/Broken files/);
  expect(await screen.findByText("Ghost.flac")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Clear reference" }));
  expect(clearStaleFiled).toHaveBeenCalledWith({ release: 1, position: "A2" });
  expect(screen.queryByText("Ghost.flac")).toBeNull();
  expect(await screen.findByText(/Cleared filed path for Ghost/)).toBeTruthy();
});

it("files a missing-on-disk file and deletes an untracked one", async () => {
  const libraryMaintenance = vi.fn(() => maintenance());
  const fileLocalFile = vi.fn(() => null);
  const deleteUntracked = vi.fn(() => null);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  mockApp({ getSettings: () => onboarded, libraryMaintenance, fileLocalFile, deleteUntracked });
  await renderApp("/library/maintenance");

  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  await openLane(/Rescue missing/);
  await userEvent.click(await screen.findByRole("button", { name: "Link to catalog" }));
  expect(fileLocalFile).toHaveBeenCalledWith({
    release: 1,
    position: "A3",
    path: "/lib/Album/03 Three.flac",
  });

  await openLane(/Untracked/);
  await userEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(deleteUntracked).toHaveBeenCalledWith({ path: "/lib/Album/extra.flac" });
});

it("checks the tracklist against Discogs and refreshes it", async () => {
  const libraryMaintenance = vi.fn(() => maintenance());
  const checkTracklist = vi.fn(() => ({
    stored: 12,
    discogs: 6,
    positionsMatch: false,
    titlesMatch: false,
    onlyInStore: ["1", "3", "5"],
    onlyOnDiscogs: ["A1", "A2", "A3"],
  }));
  const refreshTracklist = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, libraryMaintenance, checkTracklist, refreshTracklist });
  await renderApp("/library/maintenance");

  await userEvent.click(await screen.findByRole("button", { name: "Scan the library" }));
  await openLane(/Extra in folder/);
  await userEvent.click(await screen.findByRole("button", { name: "Check tracklist" }));
  expect(await screen.findByText(/Store 12 · Discogs 6/)).toBeTruthy();
  expect(checkTracklist).toHaveBeenCalledWith({ release: 1 });

  await userEvent.click(screen.getByRole("button", { name: "Refresh tracklist" }));
  expect(refreshTracklist).toHaveBeenCalledWith({ release: 1 });
});
