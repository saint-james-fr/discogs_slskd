import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, onboarded, renderApp } from "@/app/testing";
import type { ReleaseView } from "@/shared/ipc";

import {
  a2Pick,
  b1Pick,
  candidate,
  cell,
  folderView,
  manySourcesView,
  mp3File,
  openSources,
  overrideView,
  plannedView,
  sourceFile,
  sourceRow,
  sourceRows,
  sourcesScroll,
  trackCells,
  twinFile,
  view,
} from "./release-page-fixtures";

// jsdom has no scrolling: the sources pane calls this to bring a focused track into view.
Element.prototype.scrollIntoView = vi.fn();

const metaText = (row: Element) => row.querySelector(".meta")?.textContent.replace(/\s+/g, " ").trim();
const badgeText = (row: Element) => row.querySelector(".quality-badge")?.textContent.trim();
const sizeTitle = (row: Element) => row.querySelector(".size-mark")?.getAttribute("title");
const peerNames = (pane: HTMLElement) =>
  sourceRows(pane).map((row) => row.querySelector(".peer")?.textContent.trim());

it("opens one track's sources and downloads just that track", async () => {
  const downloadPicks = vi.fn(() => null);
  mockApp({
    getSettings: () => onboarded,
    getRelease: () => ({
      ...plannedView,
      release: { ...view.release, status: "candidates_found", hunting: true },
    }),
    downloadPicks,
  });
  await renderApp("/release/7");

  await userEvent.click(await screen.findByRole("button", { name: "Sources and quality for A2" }));
  const pane = await screen.findByRole("complementary", { name: "Sources" });
  const focusedMark = pane.querySelector('.track-mark[data-focused="true"]');
  expect(focusedMark?.getAttribute("title")).toBe("A2 Corporeal");
  expect(focusedMark?.textContent.trim()).toBe("A2");
  expect(
    cell(pane, "A2 Corporeal, from vinyl-keeper: FLAC 16/44, verified").classList.contains("focused"),
  ).toBe(true);

  // The row's own action still queues only its plan pick, not the pane's whole-release composition.
  await userEvent.click(within(pane).getByRole("button", { name: "Close sources" }));
  const tracklist = screen.getByRole("list", { name: "Tracklist" });
  await userEvent.click(within(tracklist).getByRole("button", { name: "Download" }));
  expect(downloadPicks).toHaveBeenCalledWith({
    releaseId: 7,
    picks: [{ position: "A2", peer: "vinyl-keeper", remotePath: a2Pick.remotePath }],
    wholeRelease: false,
  });
});

it("lists candidates best first, with what each holds and why one ranks low", async () => {
  mockApp({
    getRelease: () => ({
      ...view,
      release: { ...view.release, status: "candidates_found", hunting: true },
      candidates: [
        candidate({
          covers: [false, true, false],
          files: 1,
          foundBy: { kind: "track_search", position: "A2" },
          tracks: [null, sourceFile({ path: a2Pick.remotePath }), null],
          verified: [false, true, false],
        }),
        candidate({
          peer: "mp3-sharer",
          tier: "mp3_320",
          check: "suspect",
          flaggedFiles: 2,
          belowFloor: true,
          freeSlot: false,
          queueLength: 12,
          uploadSpeed: 200_000,
          covers: [true, true, true],
          files: 3,
          tracks: [
            mp3File({ path: "Music\\MP3\\Tender Buttons\\A1.mp3" }),
            mp3File({ path: "Music\\MP3\\Tender Buttons\\A2.mp3" }),
            mp3File({ path: "Music\\MP3\\Tender Buttons\\B1.mp3" }),
          ],
          verified: [true, true, true],
        }),
      ],
      plan: { picks: [a2Pick], leftOut: [], totalBytes: 20_000_000 },
      lastSearch: { at: 0, query: "broadcast tender buttons", found: 2 },
    }),
  });
  await renderApp("/release/7");
  const pane = await openSources();

  expect(within(pane).getByText("2 sources · 1 of 1 missing track")).toBeTruthy();
  expect(sourceRows(pane)).toHaveLength(2);
  // The floor is a gate: the above-floor vinyl-keeper leads the complete-but-below-floor mp3-sharer.
  expect(peerNames(pane)).toEqual(["vinyl-keeper", "mp3-sharer"]);
  expect(metaText(sourceRow(pane, 0))).toBe("1/2");
  expect(badgeText(sourceRow(pane, 0))).toBe("FLAC");
  expect(sizeTitle(sourceRow(pane, 0))).toBe("Sizes fit");
  expect(metaText(sourceRow(pane, 1))).toBe("2/2");
  expect(badgeText(sourceRow(pane, 1))).toBe("MP3 320");
  expect(sizeTitle(sourceRow(pane, 1))).toBe("Sizes look transcoded");

  // The plan's A2 pick is ringed, and every dot says whether that source has the file.
  const chosen = cell(pane, "A2 Corporeal, from vinyl-keeper: FLAC 16/44, verified");
  expect(chosen.classList.contains("has-file")).toBe(true);
  expect(chosen.classList.contains("chosen")).toBe(true);
  expect(chosen.disabled).toBe(false);

  const transcoded = cell(pane, "A2 Corporeal, from mp3-sharer: MP3 320, verified");
  expect(transcoded.classList.contains("has-file")).toBe(true);
  expect(transcoded.classList.contains("chosen")).toBe(false);
  expect(transcoded.disabled).toBe(false);

  const noFile = cell(pane, "A1 Michael A Grammar, from vinyl-keeper: no file");
  expect(noFile.classList.contains("has-file")).toBe(false);
  expect(noFile.disabled).toBe(true);

  // The old per-source tables and columns are gone; one row per source says the same thing.
  expect(screen.queryByRole("table", { name: "Compare sources" })).toBeNull();
  expect(screen.queryByRole("table", { name: "All sources" })).toBeNull();
  expect(within(pane).queryAllByRole("columnheader")).toHaveLength(0);

  // The last search is a metric: when it ran, and what it asked for.
  expect(screen.getByText(/· “broadcast tender buttons”/)).toBeTruthy();
  const tracks = screen.getByRole("list", { name: "Tracklist" });
  expect(trackCells(tracks).map((track) => track.state)).toEqual([
    "In library",
    "Not in library",
    "Not wanted",
  ]);
});

it("shows a contested release's sources in ranking order", async () => {
  mockApp({
    getRelease: () => ({
      ...view,
      tracks: view.tracks.map((track) => ({ ...track, filed: false, wanted: true })),
      candidates: [
        candidate({
          covers: [true, true, false],
          files: 2,
          tracks: [
            sourceFile({ path: "Music\\Keeper\\A1.flac" }),
            sourceFile({ path: "Music\\Keeper\\A2.flac" }),
            null,
          ],
          verified: [true, true, false],
        }),
        candidate({
          peer: "flac-twin",
          covers: [true, false, false],
          files: 1,
          tracks: [sourceFile({ path: "Music\\Twin\\A1.flac" }), null, null],
          verified: [true, false, false],
        }),
        candidate({
          peer: "mp3-sharer",
          tier: "mp3_320",
          belowFloor: true,
          covers: [true, true, true],
          files: 4,
          tracks: [
            mp3File({ path: "Music\\MP3\\A1.mp3" }),
            mp3File({ path: "Music\\MP3\\A2.mp3" }),
            mp3File({ path: "Music\\MP3\\B1.mp3" }),
          ],
          verified: [true, true, true],
        }),
      ],
    }),
  });
  await renderApp("/release/7");
  const pane = await openSources();

  expect(within(pane).getByText("3 sources · 0 of 3 missing tracks")).toBeTruthy();
  expect(sourceRows(pane)).toHaveLength(3);
  expect(peerNames(pane)).toEqual(["vinyl-keeper", "flac-twin", "mp3-sharer"]);
  expect(metaText(sourceRow(pane, 0))).toBe("2/3");
  expect(badgeText(sourceRow(pane, 0))).toBe("FLAC");
  expect(sizeTitle(sourceRow(pane, 0))).toBe("Sizes fit");
  expect(metaText(sourceRow(pane, 1))).toBe("1/3");
  expect(badgeText(sourceRow(pane, 1))).toBe("FLAC");
  expect(sizeTitle(sourceRow(pane, 1))).toBe("Sizes fit");
  expect(metaText(sourceRow(pane, 2))).toBe("3/3");
  expect(badgeText(sourceRow(pane, 2))).toBe("MP3 320");
  expect(sizeTitle(sourceRow(pane, 2))).toBe("Sizes fit");

  // Side by side is the rows now: has-file vs disabled, with no separate compare table.
  const keeperA2 = cell(pane, "A2 Corporeal, from vinyl-keeper: FLAC 16/44, verified");
  expect(keeperA2.classList.contains("has-file")).toBe(true);
  const twinA2 = cell(pane, "A2 Corporeal, from flac-twin: no file");
  expect(twinA2.classList.contains("has-file")).toBe(false);
  expect(twinA2.disabled).toBe(true);
  const mp3B1 = cell(pane, "B1 Interlude, from mp3-sharer: MP3 320, verified");
  expect(mp3B1.classList.contains("has-file")).toBe(true);
  const keeperB1 = cell(pane, "B1 Interlude, from vinyl-keeper: no file");
  expect(keeperB1.disabled).toBe(true);

  expect(screen.queryByRole("table", { name: "Compare sources" })).toBeNull();
  expect(within(pane).queryAllByRole("columnheader")).toHaveLength(0);
  const tracks = screen.getByRole("list", { name: "Tracklist" });
  expect(trackCells(tracks).map((track) => track.state)).toEqual([
    "Not in library",
    "Not in library",
    "Not in library",
  ]);
});

it("tones a peer name by its record, and says nothing for a clean one", async () => {
  const burned: ReleaseView = {
    ...view,
    candidates: [
      candidate({ peer: "burner", files: 3, covers: [true, true, true], queueBurns: 2 }),
      candidate({ peer: "clean", files: 3, covers: [true, true, true], queueBurns: 0 }),
    ],
  };
  mockApp({ getSettings: () => onboarded, getRelease: () => burned });
  await renderApp("/release/7");
  const pane = await openSources();

  // The record is still a tone, so "second" reads as history rather than as a bug.
  expect(within(sourceRow(pane, 0)).getByText("burner").className).toContain("burned-peer");
  expect(within(sourceRow(pane, 1)).getByText("clean").className).not.toContain("burned-peer");
});

it("lets a dot re-point one track and resets to the plan", async () => {
  const downloadPicks = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, getRelease: () => overrideView, downloadPicks });
  await renderApp("/release/7");
  const pane = await openSources();

  expect(within(pane).getByText("Download 2 · 2 best · 40 MB")).toBeTruthy();

  const twinCell = cell(pane, "A2 Corporeal, from flac-twin: FLAC 16/44, verified");
  await userEvent.click(twinCell);
  expect(twinCell.classList.contains("overridden")).toBe(true);
  expect(within(pane).getByText("Download 2 · 1 best · 1 chosen · 50 MB")).toBeTruthy();

  await userEvent.click(within(pane).getByRole("button", { name: "Download" }));
  expect(downloadPicks).toHaveBeenCalledWith({
    releaseId: 7,
    picks: [
      { position: "A2", peer: "flac-twin", remotePath: twinFile.path },
      { position: "B1", peer: "vinyl-keeper", remotePath: b1Pick.remotePath },
    ],
    wholeRelease: false,
  });

  await userEvent.click(within(pane).getByRole("button", { name: "Reset to best" }));
  expect(within(pane).getByText("Download 2 · 2 best · 40 MB")).toBeTruthy();
  expect(twinCell.classList.contains("overridden")).toBe(false);
  expect(
    cell(pane, "A2 Corporeal, from vinyl-keeper: FLAC 16/44, verified").classList.contains("chosen"),
  ).toBe(true);
});

it("unpicks a plan's file too, so a dot toggles off as well as on", async () => {
  const downloadPicks = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, getRelease: () => overrideView, downloadPicks });
  await renderApp("/release/7");
  const pane = await openSources();

  const keeperA2 = cell(pane, "A2 Corporeal, from vinyl-keeper: FLAC 16/44, verified");
  expect(keeperA2.classList.contains("chosen")).toBe(true);

  // The plan picked this file; clicking it takes the track out of the download, not just the override.
  await userEvent.click(keeperA2);
  expect(keeperA2.classList.contains("chosen")).toBe(false);
  expect(within(pane).getByText("Download 1 · 1 best · 20 MB")).toBeTruthy();

  // A second click puts it back.
  await userEvent.click(keeperA2);
  expect(keeperA2.classList.contains("chosen")).toBe(true);
  expect(within(pane).getByText("Download 2 · 2 best · 40 MB")).toBeTruthy();

  // Unpick again and the Download sends only the track that is still picked.
  await userEvent.click(keeperA2);
  await userEvent.click(within(pane).getByRole("button", { name: "Download" }));
  expect(downloadPicks).toHaveBeenCalledWith({
    releaseId: 7,
    picks: [{ position: "B1", peer: "vinyl-keeper", remotePath: b1Pick.remotePath }],
    wholeRelease: false,
  });
});

it("keeps one release's exclusions out of the release opened next", async () => {
  // The pane's exclusions are working state for one release, and a release that is already cached comes back
  // without the loading skeleton that would remount the pane — so A2 unpicked on one release must not leave A2
  // unpicked on the next one, which is a silent one-track download.
  const downloadPicks = vi.fn(() => null);
  const next: ReleaseView = {
    ...overrideView,
    release: { ...overrideView.release, id: 8, title: "Another Release" },
  };
  mockApp({
    getSettings: () => onboarded,
    getRelease: (args) => (args.releaseId === 8 ? next : overrideView),
    downloadPicks,
  });
  const { router } = await renderApp("/release/7");

  // Visit the other release first, so the next visit reads it from the cache.
  await router.push("/release/8");
  await screen.findByRole("heading", { name: "Another Release" });
  await router.push("/release/7");
  const pane = await openSources();
  await userEvent.click(cell(pane, "A2 Corporeal, from vinyl-keeper: FLAC 16/44, verified"));
  expect(within(pane).getByText("Download 1 · 1 best · 20 MB")).toBeTruthy();

  await router.push("/release/8");
  const other = await screen.findByRole("complementary", { name: "Sources" });
  expect(within(other).getByText("Download 2 · 2 best · 40 MB")).toBeTruthy();
  expect(
    cell(other, "A2 Corporeal, from vinyl-keeper: FLAC 16/44, verified").classList.contains("chosen"),
  ).toBe(true);
});

it("queues a source folder's checked files without claiming the whole release", async () => {
  const downloadPicks = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, getRelease: () => folderView, downloadPicks });
  await renderApp("/release/7");
  const pane = await openSources();

  const toggle = within(pane).getByRole("button", { name: /^vinyl-keeper, .*show its files$/ });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await userEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.getAttribute("aria-label")).toMatch(/vinyl-keeper.*hide its files/);
  expect(within(pane).getByRole("region", { name: "vinyl-keeper files" })).toBeTruthy();
  const includeA2 = within(pane).getByRole<HTMLInputElement>("checkbox", {
    name: "Include A2 from this source",
  });
  const includeB1 = within(pane).getByRole<HTMLInputElement>("checkbox", {
    name: "Include B1 from this source",
  });
  expect(includeA2.checked).toBe(true);
  expect(includeB1.checked).toBe(true);
  expect(within(pane).getByText("2 files not in the tracklist.")).toBeTruthy();

  // Only Download N acts on a folder; the old bulk controls are gone.
  expect(within(pane).queryByRole("button", { name: /Select missing/ })).toBeNull();
  expect(within(pane).queryByRole("button", { name: /^Queue/ })).toBeNull();
  expect(within(pane).queryByRole("button", { name: /Hide folder/ })).toBeNull();
  expect(within(pane).queryByRole("button", { name: /Download this source/ })).toBeNull();

  // Every file starts ticked: Download 2 is one click, no select-all dance.
  await userEvent.click(within(pane).getByRole("button", { name: "Download 2" }));
  expect(downloadPicks).toHaveBeenCalledWith({
    releaseId: 7,
    picks: [
      { position: "A2", peer: "vinyl-keeper", remotePath: a2Pick.remotePath },
      { position: "B1", peer: "vinyl-keeper", remotePath: b1Pick.remotePath },
    ],
    wholeRelease: false,
  });

  downloadPicks.mockClear();
  await userEvent.click(includeB1);
  expect(includeB1.checked).toBe(false);
  expect(within(pane).getByRole("button", { name: "Download 1" })).toBeTruthy();
  await userEvent.click(within(pane).getByRole("button", { name: "Download 1" }));
  expect(downloadPicks).toHaveBeenCalledWith({
    releaseId: 7,
    picks: [{ position: "A2", peer: "vinyl-keeper", remotePath: a2Pick.remotePath }],
    wholeRelease: false,
  });
});

it("closes the pane when the backdrop is clicked", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => plannedView });
  await renderApp("/release/7");

  await userEvent.click(await screen.findByRole("button", { name: "Open sources" }));
  await screen.findByRole("complementary", { name: "Sources" });

  await userEvent.click(screen.getByRole("button", { name: "Dismiss overlay" }));

  await waitFor(() => {
    expect(screen.queryByRole("complementary", { name: "Sources" })).toBeNull();
  });
});

it("closes the pane on Escape and returns focus to the opener", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => plannedView });
  await renderApp("/release/7");

  const opener = await screen.findByRole("button", { name: "Open sources" });
  await userEvent.click(opener);
  const pane = await screen.findByRole("complementary", { name: "Sources" });
  await waitFor(() => {
    expect(document.activeElement).toBe(pane);
  });

  await userEvent.keyboard("{Escape}");

  await waitFor(() => {
    expect(screen.queryByRole("complementary", { name: "Sources" })).toBeNull();
  });
  expect(document.activeElement).toBe(opener);
});

it("renders one row per source in order for a release with many sources", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => manySourcesView });
  await renderApp("/release/7");
  const pane = await openSources();

  expect(sourceRows(pane)).toHaveLength(8);
  expect(peerNames(pane)).toEqual(Array.from({ length: 8 }, (_, index) => `peer-${String(index + 1)}`));
  expect(sourcesScroll(pane)).toBeTruthy();
});
