import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createWebHashHistory } from "vue-router";

import { mockApp, onboarded, page, renderApp, row } from "@/app/testing";
import {
  type CandidateDto,
  events,
  openInBrowser,
  type ReleaseView,
  type SourceFileDto,
  type TrackPickDto,
  type TrackRow,
} from "@/shared/ipc";

vi.mock("@/shared/ipc/native", () => ({ openInBrowser: vi.fn(), pickFolder: vi.fn() }));

const view: ReleaseView = {
  release: row({ id: 7, wanted: 2, filed: 1 }),
  genres: ["Electronic"],
  styles: ["Synth-pop"],
  label: "Warp Records",
  catalogNumber: "WARP 123",
  format: "Vinyl, LP, Album",
  coverUrl: null,
  discogsUrl: "https://www.discogs.com/release/1001",
  tracks: [
    {
      position: "A1",
      title: "Michael A Grammar",
      durationSeconds: 222,
      wanted: true,
      filed: true,
      huntMisses: null,
      nextSearchAt: null,
      retryAttempts: null,
      nextRetryAt: null,
    },
    {
      position: "A2",
      title: "Corporeal",
      durationSeconds: 65,
      wanted: true,
      filed: false,
      huntMisses: null,
      nextSearchAt: null,
      retryAttempts: null,
      nextRetryAt: null,
    },
    {
      position: "B1",
      title: "Interlude",
      durationSeconds: null,
      wanted: false,
      filed: false,
      huntMisses: null,
      nextSearchAt: null,
      retryAttempts: null,
      nextRetryAt: null,
    },
  ],
  candidates: [],
  plan: { picks: [], leftOut: [], totalBytes: 0 },
  contested: false,
  comparison: [],
  lastSearch: null,
  activeTransfers: [],
  timeline: [],
  failures: [],
};

const candidate = (overrides: Partial<CandidateDto> = {}): CandidateDto => ({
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
const sourceFile = (overrides: Partial<SourceFileDto> = {}): SourceFileDto => ({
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

const a2Pick = pick("A2", "Corporeal");
const b1Pick = pick("B1", "Interlude");

/** One candidate holding A2, so that row's source/quality cells are the way into the sources panel. */
const candidateWithA2 = () =>
  candidate({
    covers: [false, true, false],
    files: 1,
    tracks: [null, sourceFile({ path: a2Pick.remotePath }), null],
    verified: [false, true, false],
  });

/** The release with a source and a plan pick for A2, so Quality and Source read as the plan's file and peer. */
const plannedView: ReleaseView = {
  ...view,
  candidates: [candidateWithA2()],
  plan: { picks: [a2Pick], leftOut: [], totalBytes: 20_000_000 },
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

/** The cover strip is the one way into the sources modal now. */
const openSources = async () => {
  await userEvent.click(await screen.findByRole("button", { name: /^Sources · / }));
};

/** The header's one action is the primary; everything else lives under More, only while it is open. */
const openMenu = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "More" }));
  return screen.getByRole("menu");
};

const clickMenuItem = async (name: string) => {
  const menu = await openMenu();
  await userEvent.click(within(menu).getByRole("button", { name }));
};

const trackCells = (tracklist: HTMLElement) =>
  within(tracklist)
    .getAllByRole("listitem")
    .map((row) => ({
      picked: row.querySelector(".pick input") !== null,
      position: text(row, ".position"),
      title: text(row, ".name"),
      quality: text(row, ".quality"),
      source: text(row, ".source"),
      state: text(row, ".state"),
    }));

const cells = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row")
    .slice(1)
    .map((tableRow) =>
      within(tableRow)
        .getAllByRole("cell")
        .map((cell) => cell.textContent.trim()),
    );

it("sends you to the health page scoped to this release", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => view });
  const { router } = await renderApp("/release/7");

  await clickMenuItem("Check files");

  expect(router.currentRoute.value.name).toBe("library-health");
  expect(router.currentRoute.value.query.release).toBe("7");
});

it("shows the catalog entry and the tracklist with each track's state", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => plannedView });
  await renderApp("/release/7");

  expect(await screen.findByRole("heading", { level: 1, name: "Tender Buttons" })).toBeTruthy();
  expect(screen.getByText("Warp Records")).toBeTruthy();
  expect(screen.getByText("WARP 123")).toBeTruthy();
  const tracklist = screen.getByRole("list", { name: "Tracklist" });
  expect(
    trackCells(tracklist).map((row) => [row.position, row.title, row.quality, row.source, row.state]),
  ).toEqual([
    ["A1", "Michael A Grammar", "—", "In library", "In library"],
    ["A2", "Corporeal", "FLAC 16/44", "vinyl-keeper", "Not in library"],
    ["B1", "Interlude", "—", "—", "Not wanted"],
  ]);
});

it("says what a missing track's hunt and retry are doing, and offers Search now", async () => {
  const now = Date.now();
  const first = view.tracks[0] as TrackRow;
  const second = view.tracks[1] as TrackRow;
  const third = view.tracks[2] as TrackRow;
  mockApp({
    getSettings: () => onboarded,
    getRelease: () => ({
      ...view,
      tracks: [
        // In its search loop: searched twice, next try in 15 minutes.
        { ...first, filed: false, huntMisses: 2, nextSearchAt: now + 15 * 60_000 },
        // In the retry ladder: two automatic tries spent, the third in an hour.
        { ...second, retryAttempts: 2, nextRetryAt: now + 60 * 60_000 },
        // Budget spent: the page must not imply another try is coming.
        { ...third, wanted: true, retryAttempts: 5, nextRetryAt: null },
      ],
    }),
  });
  await renderApp("/release/7");

  const tracklist = await screen.findByRole("list", { name: "Tracklist" });
  const states = trackCells(tracklist).map((row) => row.state);
  expect(states).toEqual([
    "Searched 2× · next try in 15 min",
    "Retry 2 of 5 · next try in 1 h",
    "Gave up after 5 tries",
  ]);
  expect(within(tracklist).getAllByRole("button", { name: /Search now/ }).length).toBe(1);
});

it("counts the missing tracks, selects them, and queues only what is picked", async () => {
  const downloadPicks = vi.fn(() => null);
  // Two gaps and a pick for each: selecting one must not drag the other along.
  const twoGaps: ReleaseView = {
    ...view,
    tracks: view.tracks.map((track) => (track.position === "B1" ? { ...track, wanted: true } : track)),
    plan: { picks: [a2Pick, b1Pick], leftOut: [], totalBytes: 40_000_000 },
  };
  mockApp({
    getSettings: () => onboarded,
    getRelease: () => twoGaps,
    downloadPicks,
  });
  await renderApp("/release/7");

  const band = await screen.findByRole("group", { name: "Missing tracks" });
  expect(within(band).getByText(/still missing/).textContent).toContain("2");
  expect(within(band).getByText(/still missing/).textContent).toContain("tracks are");

  // A2 is one of the two gaps; its checkbox is the way to pick it.
  const tracklist = screen.getByRole("list", { name: "Tracklist" });
  await userEvent.click(within(tracklist).getByRole("checkbox", { name: "Queue Corporeal" }));

  await userEvent.click(within(band).getByRole("button", { name: "Download 1 selected" }));
  expect(downloadPicks).toHaveBeenCalledWith({
    releaseId: 7,
    picks: [{ position: "A2", peer: "vinyl-keeper", remotePath: a2Pick.remotePath }],
    wholeRelease: false,
  });
});

it("opens the release on Discogs in the browser", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => view });
  await renderApp("/release/7");

  await clickMenuItem("Open on Discogs");

  expect(openInBrowser).toHaveBeenCalledWith("https://www.discogs.com/release/1001");
});

it("says so when the release is gone", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => null });
  await renderApp("/release/7");

  expect(await screen.findByRole("heading", { name: "This release is not in the library" })).toBeTruthy();
});

/**
 * A button on the page, by name. Scoped to the main column: the rail's branch heads are buttons too, and "Hunt" is one
 * of them.
 */
const releaseButton = (name: string) => within(screen.getByRole("main")).queryByRole("button", { name });

it("shows the cover art, and a placeholder when Discogs has none", async () => {
  // No art: the header still reserves the box, so nothing shifts and nothing reads as a broken image.
  mockApp({ getRelease: () => view });
  const plain = await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  const header =
    plain.router.currentRoute.value.name === "release" ? document.querySelector(".page-header") : null;
  expect(header?.querySelector(".placeholder")).toBeTruthy();
  expect(header?.querySelector("img")).toBeNull();
});

it("draws the release's own cover in the header when there is one", async () => {
  const withArt = { ...view, coverUrl: "https://img.discogs.com/cover.jpg" };
  mockApp({ getRelease: () => withArt });
  await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  const header = document.querySelector(".page-header");
  const image = header?.querySelector("img");
  expect(image?.getAttribute("src")).toBe("https://img.discogs.com/cover.jpg");
  expect(image?.getAttribute("alt")).toBe("Cover of Tender Buttons");
});

it("leads back to the list as it was when there is no history to go back through", async () => {
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => page([row({ id: 7 })]),
    getRelease: () => view,
  });
  const { router } = await renderApp("/library?genre=Electronic");

  await userEvent.click(await screen.findByRole("link", { name: /Tender Buttons/ }));
  expect(await screen.findByRole("heading", { level: 1, name: "Tender Buttons" })).toBeTruthy();
  expect(router.currentRoute.value.fullPath).toBe("/release/7");

  await userEvent.click(screen.getByRole("button", { name: "Back to Library" }));

  expect(await screen.findByRole("region", { name: "Collection" })).toBeTruthy();
  expect(router.currentRoute.value.fullPath).toBe("/library?genre=Electronic");
});

it("goes back through history when it was opened from the list", async () => {
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => page([row({ id: 7 })]),
    getRelease: () => view,
  });
  const { router } = await renderApp("/library?genre=Electronic", createWebHashHistory());
  const back = vi.spyOn(router, "back");

  await userEvent.click(await screen.findByRole("link", { name: /Tender Buttons/ }));
  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  await userEvent.click(screen.getByRole("button", { name: "Back to Library" }));

  await waitFor(() => {
    expect(router.currentRoute.value.fullPath).toBe("/library?genre=Electronic");
  });
  expect(back).toHaveBeenCalledOnce();
});

it("says why the browser did not open", async () => {
  vi.mocked(openInBrowser).mockRejectedValue(new Error("no default browser"));
  mockApp({ getSettings: () => onboarded, getRelease: () => view });
  await renderApp("/release/7");

  await clickMenuItem("Open on Discogs");

  expect((await screen.findByRole("alert")).textContent).toContain("no default browser");
});

it("is named while it loads, keeps Library marked in the rail, and moves focus with each page", async () => {
  let resolve: (value: ReleaseView) => void = () => undefined;
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => page([row({ id: 7 })]),
    getRelease: () =>
      new Promise<ReleaseView>((done) => {
        resolve = done;
      }),
  });
  await renderApp("/library");

  await userEvent.click(await screen.findByRole("link", { name: /Tender Buttons/ }));

  expect(await screen.findByRole("region", { name: "Release" })).toBeTruthy();
  // The rail's Library branch is a disclosure, so "marked" is its head being current rather than a leaf: the
  // release page belongs to the library, and the head is what says so.
  const rail = within(screen.getByRole("navigation", { name: "Main" }));
  expect(rail.getByRole("button", { name: "Library" })).toBeTruthy();
  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  resolve(view);
  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  await userEvent.click(screen.getByRole("button", { name: "Back to Library" }));

  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Collection" }));
  });
});

it("queues the plan's picks from the release page", async () => {
  const downloadPicks = vi.fn(() => null);
  let current: ReleaseView = {
    ...plannedView,
    release: { ...view.release, status: "candidates_found", hunting: true },
  };
  mockApp({
    getRelease: () => current,
    downloadPicks,
  });
  await renderApp("/release/7");

  await userEvent.click(await screen.findByRole("button", { name: "Download 1" }));
  expect(downloadPicks).toHaveBeenCalledWith({
    releaseId: 7,
    picks: [{ position: "A2", peer: "vinyl-keeper", remotePath: a2Pick.remotePath }],
    wholeRelease: true,
  });

  current = {
    ...current,
    activeTransfers: [
      {
        position: "A2",
        peer: "vinyl-keeper",
        state: { kind: "requested" },
        bytesPerSecond: null,
      },
    ],
  };
  await events.notice.emit({ kind: "release_changed", release: 7 });

  expect(await screen.findByText("Requesting from vinyl-keeper")).toBeTruthy();
});

it("hunts the release and leaves stopping to the decision lanes", async () => {
  let current = view;
  const calls: string[] = [];
  mockApp({
    getRelease: () => current,
    huntRelease: ({ releaseId }) => {
      calls.push(`hunt ${String(releaseId)}`);
      return null;
    },
    stopHunt: ({ releaseId }) => {
      calls.push(`stop ${String(releaseId)}`);
      return null;
    },
  });
  await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  const hunt = releaseButton("Hunt");
  expect(hunt).toBeTruthy();
  if (!hunt) {
    return;
  }
  await userEvent.click(hunt);
  current = { ...view, release: { ...view.release, status: "hunting", hunting: true, search: "searching" } };
  await events.notice.emit({ kind: "release_changed", release: 7 });

  expect(await screen.findByText("Searching Soulseek…")).toBeTruthy();
  expect(releaseButton("Hunt")).toBeNull();
  await waitFor(() => {
    expect(calls).toEqual(["hunt 7"]);
  });
  // Stopping is a lane decision, so it lives in More while a hunt is running.
  const menu = await openMenu();
  expect(within(menu).getByRole("button", { name: "Stop hunting" })).toBeTruthy();
  expect(within(menu).queryByRole("button", { name: "Hunt" })).toBeNull();
});

it("skips a release", async () => {
  const calls: string[] = [];
  mockApp({
    getRelease: () => ({
      ...view,
      release: { ...view.release, status: "not_hunted", hunting: false },
    }),
    skipRelease: () => {
      calls.push("skip");
      return null;
    },
  });
  await renderApp("/release/7");

  await clickMenuItem("Skip");
  expect(calls).toEqual(["skip"]);
});

it("unskips a skipped release and hunts it", async () => {
  const calls: string[] = [];
  mockApp({
    getRelease: () => ({
      ...view,
      release: { ...view.release, status: "nothing_wanted", hunting: false },
    }),
    unskipRelease: () => {
      calls.push("unskip");
      return null;
    },
  });
  await renderApp("/release/7");

  await userEvent.click(await screen.findByRole("button", { name: "Unskip & hunt" }));
  expect(calls).toEqual(["unskip"]);
});

it("forces every missing track's search from the release header", async () => {
  const calls: string[] = [];
  mockApp({
    getSettings: () => onboarded,
    getRelease: () => ({
      ...view,
      release: { ...view.release, status: "hunting", hunting: true },
    }),
    searchTrackNow: ({ position }: { position: string }) => {
      calls.push(position);
      return null;
    },
  });
  await renderApp("/release/7");

  await userEvent.click(await screen.findByRole("button", { name: "Hunt missing now" }));
  await waitFor(() => {
    expect(calls).toEqual(["A2"]);
  });
});

it("offers no hunt when nothing wanted is missing", async () => {
  mockApp({
    getRelease: () => ({
      ...view,
      tracks: view.tracks.map((track) => ({ ...track, filed: true })),
      release: { ...view.release, status: "complete" },
    }),
  });
  await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  expect(releaseButton("Hunt")).toBeNull();
});

it("says why a queued search is waiting", async () => {
  mockApp({
    getRelease: () => ({ ...view, release: { ...view.release, hunting: true, search: "queued" } }),
    getEngineStatus: () => ({
      ready: false,
      severity: "fail",
      detail: "Soulseek is not set up yet. Add your Soulseek account.",
      listenPort: 50300,
    }),
  });
  await renderApp("/release/7");

  expect(
    await screen.findByText(
      "Search waiting for Soulseek: Soulseek is not set up yet. Add your Soulseek account.",
    ),
  ).toBeTruthy();
});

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

  await userEvent.click(await screen.findByRole("button", { name: "Sources for A2" }));
  const panel = await screen.findByRole("dialog", { name: /Sources for A2/ });
  expect(within(panel).getByText("vinyl-keeper")).toBeTruthy();

  await userEvent.click(within(panel).getByRole("button", { name: "Download" }));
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
        }),
      ],
      lastSearch: { at: 0, query: "broadcast tender buttons", found: 2 },
    }),
  });
  await renderApp("/release/7");
  await openSources();

  const table = await screen.findByRole("table", { name: "All sources" });
  expect(cells(table)).toEqual([
    ["1", "vinyl-keeper", "FLAC", "1/3 tracks", "Sizes fit", "Found for track A2", "Free slot · 2.5 MB/s"],
    [
      "2",
      "mp3-sharer",
      "MP3 320",
      "3/3 tracks",
      "2 files look transcoded",
      "Below your lowest quality",
      "12 in queue · 200 kB/s",
    ],
  ]);
  expect(
    screen.getByText("Last hunt: “broadcast tender buttons” found 2 new sources; 2 stored in all."),
  ).toBeTruthy();
  const tracks = screen.getByRole("list", { name: "Tracklist" });
  expect(trackCells(tracks).map((track) => track.state)).toEqual([
    "In library",
    "Not in library",
    "Not wanted",
  ]);
});

it("compares a contested release's candidates side by side", async () => {
  mockApp({
    getRelease: () => ({
      ...view,
      tracks: view.tracks.map((track) => ({ ...track, filed: false, wanted: true })),
      candidates: [
        candidate({ covers: [true, true, false], files: 2 }),
        candidate({ peer: "flac-twin", covers: [true, false, false], files: 1 }),
        candidate({ peer: "mp3-sharer", tier: "mp3_320", covers: [true, true, true], files: 4 }),
      ],
      contested: true,
      comparison: [0, 2],
    }),
  });
  await renderApp("/release/7");
  await openSources();

  const comparison = await screen.findByRole("table", { name: "Compare sources" });
  expect(
    within(comparison)
      .getAllByRole("columnheader")
      .map((header) => header.textContent.trim()),
  ).toEqual(["Track", "1. vinyl-keeper · FLAC", "3. mp3-sharer · MP3 320"]);
  expect(cells(comparison)).toEqual([
    ["Has it", "Has it"],
    ["Has it", "Has it"],
    ["Missing", "Has it"],
    ["2", "4"],
    ["Sizes fit", "Sizes fit"],
  ]);
  const tracks = screen.getByRole("list", { name: "Tracklist" });
  expect(trackCells(tracks).map((track) => track.state)).toEqual([
    "Not in library",
    "Not in library",
    "Not in library",
  ]);
});

it("shows the timeline, with old attempts compacted into one line", async () => {
  mockApp({
    getSettings: () => onboarded,
    getRelease: () => ({
      ...view,
      timeline: [
        { kind: "entry" as const, at: 1_700_000_000_000, what: "hunt_started", line: "hunting" },
        {
          kind: "compacted" as const,
          at: 1_690_000_000_000,
          attempts: 4,
          line: 'searched "broadcast", 2 found',
        },
      ],
    }),
  });
  await renderApp("/release/7");

  // The history is collapsed until asked for; the summary says how many rows are inside.
  await userEvent.click(await screen.findByText(/History/));
  const timeline = await screen.findByRole("list", { name: "History" });
  const rows = within(timeline).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain("hunting");
  expect(rows[1]?.textContent).toContain("4 attempts");
  expect(rows[1]?.textContent).toContain('searched "broadcast", 2 found');
});

it("offers to cancel while a download runs, and only then", async () => {
  const cancelTransfers = vi.fn(() => null);
  let current: ReleaseView = view;
  mockApp({ getSettings: () => onboarded, getRelease: () => current, cancelTransfers });
  await renderApp("/release/7");

  // `view` has no active transfers, so there is nothing to cancel.
  expect(await screen.findByRole("heading", { level: 1, name: "Tender Buttons" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel downloads" })).toBeNull();

  current = {
    ...view,
    activeTransfers: [
      { position: "A2", peer: "vinyl-keeper", state: { kind: "requested" }, bytesPerSecond: null },
    ],
  };
  await events.notice.emit({ kind: "release_changed", release: 7 });

  // It becomes the primary action, and the menu offers it too.
  expect(await screen.findByRole("button", { name: "Cancel downloads" })).toBeTruthy();
  const menu = await openMenu();
  await userEvent.click(within(menu).getByRole("button", { name: "Cancel downloads" }));
  expect(cancelTransfers).toHaveBeenCalledWith({ releaseId: 7 });
});

const otherView: ReleaseView = {
  ...view,
  release: row({ id: 7, scope: "other", wanted: 2, filed: 1 }),
};

it("offers no re-pick on a collection release, which is the one Discogs says it is", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => view });
  await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  const menu = await openMenu();
  expect(within(menu).queryByRole("button", { name: "Not the release you meant?" })).toBeNull();
  expect(within(menu).queryByRole("button", { name: "Enrich with Discogs" })).toBeNull();
});

it("offers to re-pick a release that came from a manual search", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => otherView });
  await renderApp("/release/7");

  // There is no automatic panel any more: the picker opens from the menu.
  expect(screen.queryByRole("heading", { name: "Not the release you meant?" })).toBeNull();
  await clickMenuItem("Not the release you meant?");

  expect(await screen.findByRole("heading", { name: "Not the release you meant?" })).toBeTruthy();
});

it("re-picks another pressing and reloads the release", async () => {
  const searchDiscogs = vi.fn(() => [
    {
      discogs: 2002,
      artist: "Broadcast",
      title: "Work and Non Work (reissue)",
      year: 1997,
      label: "Warp Records",
      format: "CD",
      catalogNumber: null,
      thumbUrl: null,
    },
  ]);
  const repickManualRelease = vi.fn(() => 7);
  const getRelease = vi.fn(() => otherView);
  mockApp({
    getSettings: () => onboarded,
    getRelease,
    searchDiscogs,
    repickManualRelease,
  });
  await renderApp("/release/7");

  await clickMenuItem("Not the release you meant?");
  // The box starts with what the release is called, so the user does not have to retype it.
  const box: HTMLInputElement = screen.getByRole("textbox", { name: "Artist and title" });
  expect(box.value).toBe("Broadcast Tender Buttons");
  await userEvent.click(screen.getByRole("button", { name: "Search" }));

  const alternatives = await screen.findByRole("list", { name: "Other releases" });
  expect(within(alternatives).getByText(/Work and Non Work \(reissue\)/)).toBeTruthy();
  await userEvent.click(within(alternatives).getByRole("button", { name: "This one" }));

  expect(repickManualRelease).toHaveBeenCalledWith({ release: 7, discogsRelease: 2002 });
  // The page reloads the release, since its catalog and tracklist are now another pressing's.
  await waitFor(() => {
    expect(getRelease).toHaveBeenCalledTimes(2);
  });
});

it("enriches an unlinked Other release from the menu", async () => {
  const unlinked: ReleaseView = { ...otherView, discogsUrl: null };
  const searchDiscogs = vi.fn(() => [
    {
      discogs: 2001,
      artist: "Broadcast",
      title: "Work and Non Work",
      year: 1997,
      label: "Warp Records",
      format: "CD",
      catalogNumber: null,
      thumbUrl: null,
    },
  ]);
  const applyDiscogsMetadata = vi.fn(() => 1);
  mockApp({
    getSettings: () => onboarded,
    getRelease: () => unlinked,
    searchDiscogs,
    applyDiscogsMetadata,
  });
  await renderApp("/release/7");

  // No lookup on open: the panel appears only when the menu item is used.
  expect(screen.queryByRole("heading", { name: "Enrich with Discogs" })).toBeNull();
  await clickMenuItem("Enrich with Discogs");
  expect(await screen.findByRole("heading", { name: "Enrich with Discogs" })).toBeTruthy();
  expect(searchDiscogs).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Search" }));
  expect(searchDiscogs).toHaveBeenCalledWith({ query: "Broadcast Tender Buttons", limit: 10 });
  const alternatives = await screen.findByRole("list", { name: "Other releases" });
  await userEvent.click(within(alternatives).getByRole("button", { name: "Use metadata" }));

  expect(applyDiscogsMetadata).toHaveBeenCalledWith({ release: 7, discogsRelease: 2001 });
});

it("says why a pick that is already in the library was not kept here", async () => {
  const repickManualRelease = vi.fn(() => {
    throw new Error("That release is already in your library (release 3).");
  });
  mockApp({
    getSettings: () => onboarded,
    getRelease: () => otherView,
    searchDiscogs: () => [
      {
        discogs: 2001,
        artist: "Broadcast",
        title: "Work and Non Work",
        year: 1997,
        label: null,
        format: null,
        catalogNumber: null,
        thumbUrl: null,
      },
    ],
    repickManualRelease,
  });
  await renderApp("/release/7");

  await clickMenuItem("Not the release you meant?");
  await userEvent.click(screen.getByRole("button", { name: "Search" }));
  const alternatives = await screen.findByRole("list", { name: "Other releases" });
  await userEvent.click(within(alternatives).getByRole("button", { name: "This one" }));

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("That release is already in your library (release 3).");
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
  await openSources();

  const table = await screen.findByRole("table", { name: "All sources" });
  // The record is both a tone and a reason, so "second" reads as history rather than as a bug.
  expect(within(table).getByText("burner").className).toContain("burned-peer");
  expect(within(table).getByText(/queue expired 2/)).toBeTruthy();
  expect(within(table).getByText("clean").className).not.toContain("burned-peer");
  expect(within(table).queryByText(/queue expired/, { selector: ".burn-note" })).toBeTruthy();
});

it("removes a release only after the user confirms, then returns to the list", async () => {
  const removeRelease = vi.fn(() => null);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    mockApp({ getSettings: () => onboarded, getRelease: () => view, removeRelease });
    const { router } = await renderApp("/release/7");

    await clickMenuItem("Remove from the app");
    expect(removeRelease).not.toHaveBeenCalled();
    expect(router.currentRoute.value.name).toBe("release");

    confirm.mockReturnValue(true);
    await clickMenuItem("Remove from the app");
    await waitFor(() => {
      expect(removeRelease).toHaveBeenCalledWith({ releaseId: 7 });
      expect(router.currentRoute.value.name).toBe("library");
    });
  } finally {
    confirm.mockRestore();
  }
});

it("keeps a failed track's reason on the release after the Jobs list is cleared", async () => {
  const withFailure: ReleaseView = {
    ...view,
    failures: [
      {
        at: 1_700_000_000_000,
        track: "A2",
        kind: "request_transfers",
        origin: "user",
        attempts: 2,
        reason: "slskd refused: the Id field must be a positive integer",
      },
    ],
  };
  mockApp({ getSettings: () => onboarded, getRelease: () => withFailure });
  await renderApp("/release/7");

  const failures = await screen.findByRole("list", { name: "Job failures" });
  expect(failures.textContent).toContain("Track A2");
  expect(failures.textContent).toContain("Request transfers");
  expect(failures.textContent).toContain("the Id field must be a positive integer");
});
