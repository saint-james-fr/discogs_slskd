import { screen, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";

import { row } from "@/app/testing";
import type { CandidateDto, ReleaseView, SourceFileDto, TrackPickDto } from "@/shared/ipc";

export const view: ReleaseView = {
  release: row({ id: 7, wanted: 2, filed: 1 }),
  genres: ["Electronic"],
  styles: ["Synth-pop"],
  label: "Warp Records",
  catalogNumber: "WARP 123",
  format: "Vinyl, LP, Album",
  coverUrl: null,
  discogsUrl: "https://www.discogs.com/release/1001",
  libraryFolder: null,
  tracks: [
    {
      position: "A1",
      title: "Michael A Grammar",
      durationSeconds: 222,
      wanted: true,
      filed: true,
      filedPath: "/Music/Broadcast - Tender Buttons/A1.flac",
      huntMisses: null,
      nextSearchAt: null,
      retryAttempts: null,
      nextRetryAt: null,
      planAvailability: null,
    },
    {
      position: "A2",
      title: "Corporeal",
      durationSeconds: 65,
      wanted: true,
      filed: false,
      filedPath: null,
      huntMisses: null,
      nextSearchAt: null,
      retryAttempts: null,
      nextRetryAt: null,
      planAvailability: null,
    },
    {
      position: "B1",
      title: "Interlude",
      durationSeconds: null,
      wanted: false,
      filed: false,
      filedPath: null,
      huntMisses: null,
      nextSearchAt: null,
      retryAttempts: null,
      nextRetryAt: null,
      planAvailability: null,
    },
  ],
  candidates: [],
  plan: { picks: [], leftOut: [], totalBytes: 0 },
  lastSearch: null,
  activeTransfers: [],
  timeline: [],
  primary: { kind: "none", label: "" },
  failures: [],
};

export const candidate = (overrides: Partial<CandidateDto> = {}): CandidateDto => ({
  peer: "vinyl-keeper",
  directory: "Music\\Broadcast\\Tender Buttons",
  foundBy: { kind: "release_search" },
  tier: "flac",
  check: "clean",
  flaggedFiles: 0,
  files: 3,
  covers: [true, true, true],
  tracks: [null, null, null],
  extras: 0,
  verified: [true, true, true],
  belowFloor: false,
  partial: false,
  freeSlot: true,
  uploadSpeed: 2_500_000,
  queueLength: 0,
  queueBurns: 0,
  ...overrides,
});

/** A file as the peer described it: `fileQuality` turns this into the tracklist's Quality cell. */
export const sourceFile = (overrides: Partial<SourceFileDto> = {}): SourceFileDto => ({
  path: "Music\\Broadcast\\Tender Buttons\\02 Corporeal.flac",
  size: 20_000_000,
  extension: "flac",
  bitRate: 900_000,
  bitDepth: 16,
  sampleRate: 44_100,
  lengthSecs: 65,
  ...overrides,
});

/** A plan pick for one track, which the tracklist's Quality/Source cells and row Download read. */
const pick = (position: string, title: string, overrides: Partial<TrackPickDto> = {}): TrackPickDto => {
  const directory = "Music\\Broadcast\\Tender Buttons";
  const remotePath = `${directory}\\${position} ${title}.flac`;
  return {
    position,
    peer: "vinyl-keeper",
    directory,
    remotePath,
    file: sourceFile({ path: remotePath }),
    verified: true,
    ...overrides,
  };
};

export const a2Pick = pick("A2", "Corporeal");
export const b1Pick = pick("B1", "Interlude");

/** One candidate holding A2, so that row's source/quality cells are the way into the sources panel. */
const candidateWithA2 = () =>
  candidate({
    covers: [false, true, false],
    files: 1,
    tracks: [null, sourceFile({ path: a2Pick.remotePath }), null],
    verified: [false, true, false],
  });

/** The release with a source and a plan pick for A2, so Quality and Source read as the plan's file and peer. */
export const plannedView: ReleaseView = {
  ...view,
  candidates: [candidateWithA2()],
  plan: { picks: [a2Pick], leftOut: [], totalBytes: 20_000_000 },
  primary: { kind: "download", label: "Download 1" },
};

export const mp3File = (overrides: Partial<SourceFileDto> = {}): SourceFileDto =>
  sourceFile({
    extension: "mp3",
    bitRate: 320,
    bitDepth: null,
    sampleRate: null,
    ...overrides,
  });

/** All three tracks wanted and missing, for the multi-track matrix and folder tests. */
const threeGaps = (): ReleaseView => ({
  ...view,
  tracks: view.tracks.map((track) => ({ ...track, wanted: true, filed: false })),
});

/** A peer holding this release's A2 and B1 files, for choosing and expanding a folder. */
const keeperWithBoth = () =>
  candidate({
    covers: [false, true, true],
    files: 2,
    extras: 2,
    tracks: [null, sourceFile({ path: a2Pick.remotePath }), sourceFile({ path: b1Pick.remotePath })],
    verified: [false, true, true],
  });

export const twinFile = sourceFile({
  path: "Music\\Flac Twin\\Tender Buttons\\02 Corporeal.flac",
  size: 30_000_000,
});

/** A second peer holding A2 at a different size, so an override changes the footer and the payload. */
const twinCandidate = () =>
  candidate({
    peer: "flac-twin",
    directory: "Music\\Flac Twin\\Tender Buttons",
    covers: [false, true, false],
    files: 1,
    tracks: [null, twinFile, null],
    verified: [false, true, false],
  });

/** Three gaps, two plan picks, and an override source for A2. */
export const overrideView: ReleaseView = {
  ...threeGaps(),
  candidates: [keeperWithBoth(), twinCandidate()],
  plan: {
    picks: [a2Pick, b1Pick],
    leftOut: [{ position: "A1", why: "no_source" }],
    totalBytes: 40_000_000,
  },
  primary: { kind: "download", label: "Download 2" },
};

/** Three gaps, with one peer holding two of them, so a folder selection is not the whole release. */
export const folderView: ReleaseView = {
  ...threeGaps(),
  candidates: [keeperWithBoth()],
  plan: {
    picks: [a2Pick, b1Pick],
    leftOut: [{ position: "A1", why: "no_source" }],
    totalBytes: 40_000_000,
  },
  primary: { kind: "download", label: "Download 2" },
};

/** Eight sources, for the transposed matrix's many-sources case. */
export const manySourcesView: ReleaseView = {
  ...view,
  candidates: Array.from({ length: 8 }, (_, index) =>
    candidate({
      peer: `peer-${String(index + 1)}`,
      directory: `Music\\Peer ${String(index + 1)}\\Tender Buttons`,
      covers: [false, true, false],
      files: 1,
      tracks: [null, sourceFile({ path: `Music\\Peer ${String(index + 1)}\\02 Corporeal.flac` }), null],
      verified: [false, true, false],
    }),
  ),
  plan: { picks: [a2Pick], leftOut: [], totalBytes: 20_000_000 },
  primary: { kind: "download", label: "Download 1" },
};

/**
 * Each track row's cells by their column class, so adding a column (the gap checkbox) does not silently shift
 * every assertion.
 */
/** The text inside one column of a row, which every row is expected to have. */
const text = (row: Element, selector: string) => {
  const cell = row.querySelector(selector);
  if (cell === null) {
    throw new Error(`a track row has no ${selector} cell`);
  }
  return cell.textContent.trim();
};

/** The sources card is the one way into the sources pane. */
export const openSources = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "Open sources" }));
  return screen.findByRole("complementary", { name: "Sources" });
};

/** The scrolling area that holds the sticky track strip and every source row. */
export const sourcesScroll = (pane: HTMLElement) => {
  const found = pane.querySelector<HTMLElement>(".sources-scroll");
  if (!found) {
    throw new Error("the sources pane has no scrolling matrix");
  }
  return found;
};

/** One row per source, in acquisition-rank order. */
export const sourceRows = (pane: HTMLElement) => [...pane.querySelectorAll<HTMLElement>(".source-row")];

export const sourceRow = (pane: HTMLElement, index: number) => {
  const found = sourceRows(pane)[index];
  if (!found) {
    throw new Error(`the sources pane has no source row ${String(index)}`);
  }
  return found;
};

/** A matrix cell, found by the file its accessible name describes. */
export const cell = (pane: HTMLElement, label: string) => {
  const found = [...pane.querySelectorAll<HTMLButtonElement>("button[aria-label]")].find(
    (button) => button.getAttribute("aria-label") === label,
  );
  if (!found) {
    throw new Error(`the sources matrix has no cell labelled “${label}”`);
  }
  return found;
};

/** The hero's ellipsis menu: the secondary actions, one row each. */
export const openMenu = async () => {
  const more = await screen.findByRole("button", { name: "More actions" });
  await userEvent.click(more);
  const menu = document.querySelector<HTMLElement>(".menu");
  if (menu === null) {
    throw new Error("the actions menu did not open");
  }
  return menu;
};

export const clickMenuItem = async (name: string) => {
  const actions = await openMenu();
  await userEvent.click(within(actions).getByRole("menuitem", { name }));
};

export const trackCells = (tracklist: HTMLElement) =>
  within(tracklist)
    .getAllByRole("listitem")
    .map((row) => ({
      position: text(row, ".position"),
      title: text(row, ".name"),
      quality: text(row, ".quality"),
      state: text(row, ".state"),
    }));

/**
 * A button on the page, by name. Scoped to the main column: the rail's branch heads are buttons too, and "Hunt" is one
 * of them. Tracklist row actions (per-track Hunt) are excluded so hero/metrics verbs stay unambiguous.
 */
export const releaseButton = (name: string) => {
  const main = screen.getByRole("main");
  const tracklist = within(main).queryByRole("list", { name: "Tracklist" });
  return (
    within(main)
      .queryAllByRole("button", { name })
      .find((button) => tracklist === null || !tracklist.contains(button)) ?? null
  );
};

export const otherView: ReleaseView = {
  ...view,
  release: row({ id: 7, scope: "other", wanted: 2, filed: 1 }),
};
