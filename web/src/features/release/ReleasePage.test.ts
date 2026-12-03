import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createWebHashHistory } from "vue-router";

import { mockApp, onboarded, page, renderApp, row } from "@/app/testing";
import { events, type ReleaseView, type ScanReleaseArtworkDto, type TrackRow } from "@/shared/ipc";

import { a2Pick, plannedView, trackCells, view } from "./release-page-fixtures";

it("scans on-disk artwork when tracks are filed even without a library folder path on the view", async () => {
  const scanReleaseArtwork = vi.fn((): ScanReleaseArtworkDto => ({
    variants: [
      {
        fingerprint: "a",
        thumbBase64: "YQ==",
        previewBase64: "YQ==",
        mime: "image/jpeg",
        width: 480,
        height: 480,
        sources: ["embedded"],
        positions: ["A1"],
      },
    ],
    scannedTracks: 1,
    totalTracks: 1,
    catalogCoverUrl: "https://i.discogs.com/cover.jpg",
    settled: false,
  }));
  const filedNoFolder = {
    ...plannedView,
    libraryFolder: null,
    tracks: plannedView.tracks.map((track, index) => ({ ...track, filed: index === 0 })),
  };
  mockApp({ getSettings: () => onboarded, getRelease: () => filedNoFolder, scanReleaseArtwork });
  await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  await waitFor(() => {
    expect(scanReleaseArtwork).toHaveBeenCalledWith({ releaseId: 7 });
  });
  expect(await screen.findByText("Reading cover art from filed tracks…")).toBeTruthy();
  await waitFor(() => {
    expect(screen.getByRole("heading", { name: "Discogs" })).toBeTruthy();
  });
});

it("shows a short aligned message when on-disk art already matches Discogs", async () => {
  const settledScan: ScanReleaseArtworkDto = {
    variants: [
      {
        fingerprint: "abc",
        thumbBase64: "YQ==",
        previewBase64: "YQ==",
        mime: "image/jpeg",
        width: 480,
        height: 480,
        sources: ["embedded"] as const,
        positions: ["A1"],
      },
    ],
    scannedTracks: 1,
    totalTracks: 1,
    catalogCoverUrl: "https://i.discogs.com/cover.jpg",
    settled: true,
  };
  const scanReleaseArtwork = vi.fn(() => settledScan);
  const filed = {
    ...plannedView,
    libraryFolder: "/Music/Album",
    tracks: plannedView.tracks.map((track, index) => ({ ...track, filed: index === 0 })),
  };
  mockApp({ getSettings: () => onboarded, getRelease: () => filed, scanReleaseArtwork });
  await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  await waitFor(() => {
    expect(scanReleaseArtwork).toHaveBeenCalledWith({ releaseId: 7 });
  });
  await waitFor(() => {
    expect(screen.getByText(/Filed tracks match the Discogs cover/)).toBeTruthy();
  });
  expect(screen.queryByRole("heading", { name: "Discogs" })).toBeNull();
});

it("does not scan on-disk artwork when nothing is filed yet", async () => {
  const scanReleaseArtwork = vi.fn();
  const nothingFiled = {
    ...plannedView,
    libraryFolder: null,
    tracks: plannedView.tracks.map((track) => ({ ...track, filed: false })),
  };
  mockApp({ getSettings: () => onboarded, getRelease: () => nothingFiled, scanReleaseArtwork });
  await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  expect(scanReleaseArtwork).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "On-disk artwork" })).toBeNull();
});

it("shows the catalog entry and the tracklist with each track's state", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => plannedView });
  await renderApp("/release/7");

  expect(await screen.findByRole("heading", { level: 1, name: "Tender Buttons" })).toBeTruthy();
  const meta = screen.getByRole("list", { name: "Release details" });
  expect(meta.textContent).toContain("Warp Records · WARP 123");
  expect(meta.textContent).toContain("2005");
  const tracklist = screen.getByRole("list", { name: "Tracklist" });
  expect(trackCells(tracklist).map((row) => [row.position, row.title, row.quality, row.state])).toEqual([
    ["A1", "Michael A Grammar", "—", "In library"],
    ["A2", "Corporeal", "FLAC 16/44", "Not in library"],
    ["B1", "Interlude", "—", "Not wanted"],
  ]);
  expect(within(tracklist).getByRole("button", { name: "Hunt" })).toBeTruthy();
});

it("hunts an unticked track from the tracklist (want + hunt)", async () => {
  const huntTrack = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, getRelease: () => plannedView, huntTrack });
  await renderApp("/release/7");

  const tracklist = await screen.findByRole("list", { name: "Tracklist" });
  await userEvent.click(within(tracklist).getByRole("button", { name: "Hunt" }));
  expect(huntTrack).toHaveBeenCalledWith({ releaseId: 7, position: "B1" });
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
  // The pill is the state; the count and the wait sit under the track's name.
  const states = trackCells(tracklist).map((row) => row.state);
  expect(states).toEqual(["Hunting", "Retrying", "Gave up"]);
  expect(within(tracklist).getByText(/Searched 2×, next in 15 min/)).toBeTruthy();
  expect(within(tracklist).getByText(/Retry 2\/5, next in 1 h/)).toBeTruthy();
  expect(within(tracklist).getByText(/Gave up after 5 tries/)).toBeTruthy();
  expect(within(tracklist).getAllByRole("button", { name: /Search now/ }).length).toBe(1);
});

it("says so when the release is gone", async () => {
  mockApp({ getSettings: () => onboarded, getRelease: () => null });
  await renderApp("/release/7");

  expect(await screen.findByRole("heading", { name: "This release is not in the library" })).toBeTruthy();
});

it("shows the cover art, and a placeholder when Discogs has none", async () => {
  // No art: the header still reserves the box, so nothing shifts and nothing reads as a broken image.
  mockApp({ getRelease: () => view });
  const plain = await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  const header = plain.router.currentRoute.value.name === "release" ? document.querySelector(".hero") : null;
  expect(header?.querySelector(".placeholder")).toBeTruthy();
  expect(header?.querySelector("img")).toBeNull();
});

it("draws the release's own cover in the header when there is one", async () => {
  const withArt = { ...view, coverUrl: "https://img.discogs.com/cover.jpg" };
  mockApp({ getRelease: () => withArt });
  await renderApp("/release/7");

  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  const header = document.querySelector(".hero");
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
        expectedSize: null,
      },
    ],
  };
  await events.notice.emit({ kind: "release_changed", release: 7 });

  expect(await screen.findByText("Requesting")).toBeTruthy();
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

  // The card shows the recent past, newest first; the rest is one click away.
  const timeline = await screen.findByRole("list", { name: "Activity" });
  const rows = within(timeline).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain("hunting");
  expect(rows[1]?.textContent).toContain("4 attempts");
  expect(rows[1]?.textContent).toContain('searched "broadcast", 2 found');
  expect(screen.queryByRole("button", { name: /Show .* more/ })).toBeNull();
});

it("shows four recent activity rows and ten more on request", async () => {
  mockApp({
    getSettings: () => onboarded,
    getRelease: () => ({
      ...view,
      timeline: Array.from({ length: 25 }, (_unused, index) => ({
        kind: "entry" as const,
        at: 1_700_000_000_000 + index,
        what: "hunt_started",
        line: `event ${String(index + 1)}`,
      })),
    }),
  });
  await renderApp("/release/7");

  const activity = await screen.findByRole("list", { name: "Activity" });
  expect(within(activity).getAllByRole("listitem")).toHaveLength(4);
  expect(within(activity).getAllByRole("listitem")[0]?.textContent).toContain("event 1");

  await userEvent.click(screen.getByRole("button", { name: "Show 10 more" }));
  expect(within(activity).getAllByRole("listitem")).toHaveLength(14);

  await userEvent.click(screen.getByRole("button", { name: "Show 10 more" }));
  expect(within(activity).getAllByRole("listitem")).toHaveLength(24);

  await userEvent.click(screen.getByRole("button", { name: "Show 1 more" }));
  expect(within(activity).getAllByRole("listitem")).toHaveLength(25);
  expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Show less" }));
  expect(within(activity).getAllByRole("listitem")).toHaveLength(4);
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
