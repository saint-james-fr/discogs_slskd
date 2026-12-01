/**
 * Browser harness for the UI audit: renders any page of the rebuild with seeded data, no Tauri.
 *
 * `mockCommands` installs handlers through Tauri's `mockIPC`, which only needs `window.__TAURI_INTERNALS__` — plain
 * JS, so the real components, routes and query layer all run unchanged in a browser. That is the point: what this
 * renders is what the app renders, not an approximation of it.
 *
 * Dev-only. It is a separate HTML entry (`audit.html`) that the bundler never includes in the app, because nothing in
 * `main.ts` imports it.
 *
 * Usage: http://127.0.0.1:5274/audit.html#/library, /settings, /release/7, /transfers, ...
 */
import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp } from "vue";
import { createWebHashHistory } from "vue-router";

import App from "@/app/App.vue";
import { bridgeNotices } from "@/app/notices";
import { createQueryClient } from "@/app/queries";
import { createAppRouter } from "@/app/router";
import { onboarded, page, row } from "@/app/testing";
import type { ReleaseRow, ReleaseView, TrackRow } from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";
import "./shared/ui/tokens.css";
import "./shared/ui/base.css";

/**
 * A collection with enough shape to judge a screen by: several artists and years, three statuses, a wantlist row, and
 * an "Other" release, so every facet has something in it and the list fills a window.
 */
const artists = [
  ["2000 Black", "Make It Hard", 2015],
  ["Broadcast", "Tender Buttons", 2005],
  ["Broadcast", "The Noise Made by People", 2000],
  ["Burial", "Untrue", 2007],
  ["Theo Parrish", "Ugly Edits Vol. 3", 2011],
  ["Larry Heard", "Sceneries Not Songs", 1992],
  ["Moodymann", "Silentintroduction", 1997],
  ["Nuyorican Soul", "Nuyorican Soul", 1997],
  ["Stereolab", "Dots and Loops", 1997],
  ["Stereolab", "Emperor Tomato Ketchup", 1996],
  ["Kerri Chandler", "Bigga Mix", 1994],
  ["Innerzone Orchestra", "Programmed", 1999],
];

const statuses = ["not_hunted", "hunting", "candidates_found", "transferring", "complete"] as const;

const seededRows = (): ReleaseRow[] =>
  artists.map(([artist, title, year], index) =>
    row({
      id: index + 1,
      artist: String(artist),
      title: String(title),
      year: Number(year),
      scope: index === 9 ? "wantlist" : index === 11 ? "other" : "collection",
      status: statuses[index % statuses.length] ?? "not_hunted",
      hunting: index % statuses.length === 1,
      wanted: 3 + (index % 9),
      filed: index % statuses.length === 4 ? 3 + (index % 9) : 0,
    }),
  );

/**
 * The list as the app answers it: the same rows filtered by the scope the request asks for, so a page fixed to the
 * wantlist shows the wantlist rather than the whole library. Without this the harness would render every page with
 * the same twelve rows and the screenshots would be lies about what the page does.
 */
const seededList = (request: { scope: string | null; status: string | null }) => {
  const all = seededRows();
  const inScope = all.filter((each) => request.scope === null || each.scope === request.scope);
  const rows = inScope.filter((each) => request.status === null || each.status === request.status);
  // Facets count under every filter but their own: the scope facet ignores the scope, every other facet respects it.
  // Getting this right matters — the wantlist page's strip reads its statuses from here.
  const own = page(inScope, inScope.length).facets;
  return { ...page(rows, rows.length), facets: { ...own, scopes: page(all, all.length).facets.scopes } };
};

const track = (position: string, title: string, overrides: Partial<TrackRow> = {}): TrackRow => ({
  position,
  title,
  durationSeconds: 200,
  wanted: true,
  filed: false,
  huntMisses: null,
  nextSearchAt: null,
  retryAttempts: null,
  nextRetryAt: null,
  ...overrides,
});

const TENDER_TITLES = ["Paper Girl", "Microscopic", "Black Cat", "Where Youth and Laughter Go"];

const sourceFile = (
  index: number,
  extension: string,
): NonNullable<ReleaseView["candidates"][number]["tracks"][number]> => ({
  path: `Music\\Broadcast\\Tender Buttons\\0${String(index + 1)} ${TENDER_TITLES[index] ?? "Track"}.${extension}`,
  size: extension === "flac" ? 28_000_000 : 9_600_000,
  extension,
  bitRate: extension === "flac" ? null : 320_000,
  bitDepth: extension === "flac" ? 16 : null,
  sampleRate: extension === "flac" ? 44_100 : null,
  lengthSecs: 200,
});

const vinylPick = sourceFile(3, "flac");

/** One release with a mixed tracklist, so the release page shows every per-track state at once. */
const releaseView = (id: number): ReleaseView => {
  // The page is seeded for /release/7 whatever the list calls id 7: the audit is about this release's surface.
  const found = row({
    id,
    artist: "Broadcast",
    title: "Tender Buttons",
    year: 2005,
    status: "candidates_found",
    hunting: true,
    wanted: 3,
    filed: 1,
  });
  return {
    release: found,
    genres: ["Electronic", "House"],
    styles: ["Deep House", "Techno"],
    label: "Warp Records",
    catalogNumber: "WARP 123",
    format: 'Vinyl, 12", EP',
    coverUrl: null, // null on purpose: the release hero's placeholder is what the audit needs to show.
    discogsUrl: "https://www.discogs.com/release/1001",
    tracks: [
      track("A1", "Paper Girl", { filed: true }),
      track("A2", "Microscopic"),
      track("B1", "Black Cat", { wanted: false }),
      track("B2", "Where Youth and Laughter Go", { retryAttempts: 2, nextRetryAt: 1_700_000_900_000 }),
    ],
    plan: {
      picks: [
        {
          position: "B2",
          peer: "vinyl-keeper",
          directory: "Music\\Broadcast\\Tender Buttons",
          remotePath: vinylPick.path,
          file: vinylPick,
          verified: true,
        },
      ],
      leftOut: [],
      totalBytes: 28_000_000,
    },
    candidates: [
      {
        peer: "vinyl-keeper",
        directory: "Music\\Broadcast\\Tender Buttons",
        foundBy: { kind: "release_search" },
        tier: "flac",
        check: "clean",
        flaggedFiles: 0,
        files: 4,
        covers: [true, true, true, true],
        tracks: [sourceFile(0, "flac"), sourceFile(1, "flac"), sourceFile(2, "flac"), vinylPick],
        extras: 0,
        verified: [true, true, true, true],
        belowFloor: false,
        partial: false,
        freeSlot: true,
        uploadSpeed: 320_000,
        queueLength: 0,
        queueBurns: 0,
      },
      {
        peer: "mp3-sharer",
        directory: "Music\\Broadcast\\Tender Buttons [mp3]",
        foundBy: { kind: "release_search" },
        tier: "mp3_320",
        check: "unverified",
        flaggedFiles: 1,
        files: 4,
        covers: [true, true, false, true],
        tracks: [sourceFile(0, "mp3"), sourceFile(1, "mp3"), null, sourceFile(3, "mp3")],
        extras: 0,
        verified: [true, true, false, true],
        belowFloor: true,
        partial: false,
        freeSlot: false,
        uploadSpeed: 90_000,
        queueLength: 12,
        queueBurns: 1,
      },
    ],
    contested: true,
    comparison: [0, 1],
    lastSearch: { at: 1_700_000_000_000, query: "broadcast tender buttons", found: 2 },
    activeTransfers: [
      {
        position: "A2",
        peer: "vinyl-keeper",
        state: { kind: "in_progress", bytes: 12_000_000 },
        bytesPerSecond: 2_400_000,
      },
    ],
    timeline: [
      { kind: "entry", at: 1_700_000_000_000, what: "hunt_started", line: "hunting" },
      {
        kind: "entry",
        at: 1_699_999_000_000,
        what: "searched",
        line: 'searched "broadcast tender buttons", 2 found',
      },
      { kind: "compacted", at: 1_699_000_000_000, attempts: 4, line: "4 earlier searches" },
    ],
    failures: [
      {
        at: 1_700_000_000_000,
        track: "A2",
        kind: "request_transfers",
        origin: "user",
        attempts: 2,
        reason: "slskd refused: the Id field must be a positive integer",
      },
      {
        at: 1_699_999_000_000,
        track: null,
        kind: "release_search",
        origin: "auto",
        attempts: 5,
        reason: "slskd refused: The Id field must be a positive integer",
      },
    ],
  };
};

mockCommands({
  getSettings: () => onboarded,
  getEngineStatus: () => ({
    ready: true,
    severity: "ok",
    detail: "Soulseek is connected and signed in.",
    listenPort: 50300,
  }),
  getNeedsYou: () => ({
    rows: [
      {
        release: 1,
        artist: "2000 Black",
        title: "Make It Hard",
        thumbUrl: null,
        lastSearchedAt: null,
        lanes: [{ lane: "under_your_floor", track: "A1" }],
      },
      {
        release: 3,
        artist: "Broadcast",
        title: "The Noise Made by People",
        thumbUrl: null,
        lastSearchedAt: null,
        lanes: [{ lane: "contested", track: null }],
      },
      {
        release: 2,
        artist: "Broadcast",
        title: "Tender Buttons",
        thumbUrl: null,
        lastSearchedAt: null,
        lanes: [{ lane: "not_found_yet", track: "B2" }],
      },
    ],
    badge: 2,
    cantFile: 0,
    contested: 1,
    incompleteAlbum: 0,
    outOfRetries: 0,
    searchStopped: 0,
    underYourFloor: 1,
    unverified: 0,
    notFoundYet: 1,
  }),
  getAuto: () => ({
    searchOn: true,
    transferOn: false,
    includeWantlist: false,
    paused: null,
    schedule: { startMinute: 0, endMinute: 0, days: [true, true, true, true, true, true, true] },
    hunts: 12,
    downloads: 4,
  }),
  getHandling: () => [
    {
      release: 2,
      artist: "Broadcast",
      title: "Tender Buttons",
      thumbUrl: null,
      track: "B2",
      attempts: 2,
      nextTryAt: 1_700_000_900_000,
    },
  ],
  getConnections: () => [
    { name: "Soulseek engine", link: "ok", detail: "Soulseek is connected and signed in." },
    { name: "Inbound port", link: "fail", detail: "Connection refused (port 50300)." },
    { name: "Folders", link: "ok", detail: "Downloads, incomplete and library all readable." },
  ],
  getRunning: () => ({ hunts: 2, transfers: 1, autoSearch: true, autoTransfer: false }),
  getAppInfo: () => ({ version: "0.1.0" }),
  clearSearchQueue: () => ({ hunts: 0, transfers: 0, automationOff: false, failures: [] }),
  cancelAllDownloads: () => ({ hunts: 0, transfers: 0, automationOff: false, failures: [] }),
  stopAllAutomation: () => ({ hunts: 0, transfers: 0, automationOff: true, failures: [] }),
  repointLibraryRoot: () => 0,
  repointPreview: () => 0,
  cancelCleanup: () => undefined,
  listLibraryReports: () => [],
  clearLibraryReports: () => 0,
  saveReportCopy: () => "",
  renameTracks: () => ({ done: [], failed: [], logError: null }),
  fileTracks: () => ({ done: [], failed: [], logError: null }),
  saveLibraryReport: () => ({ markdown: "/tmp/library-report.md", json: "/tmp/library-report.json" }),
  repairRollups: () => ({ releases: 0, statuses: 0 }),
  listReleases: ({ request }) => seededList(request),
  getRelease: ({ releaseId }) => releaseView(releaseId),
  getStatistics: () => ({
    accounting: {
      inLibrary: 998,
      notHunted: 400,
      searchedNoMatch: 100,
      waitingOnYou: 197,
      working: 0,
      total: 1695,
    },
    funnel: [
      { status: "complete", count: 998 },
      { status: "not_hunted", count: 400 },
      { status: "hunting", count: 100 },
    ],
    byScope: [
      { scope: "collection", count: 1500 },
      { scope: "wantlist", count: 180 },
      { scope: "other", count: 15 },
    ],
    filedTracks: 12_408,
    failedTransfers: 4,
    searched: 1_295,
    genres: [
      { genre: "Electronic", inLibrary: 420, total: 610 },
      { genre: "Rock", inLibrary: 260, total: 340 },
      { genre: "Jazz", inLibrary: 80, total: 150 },
    ],
    enrichment: { total: 1695, withGenres: 1500, withCover: 1620, withDiscogs: 1695 },
    failures: [
      { reason: "peer_offline", releases: 2 },
      { reason: "queue_timeout", releases: 1 },
    ],
  }),
  getDiagnostics: () => ({
    ok: false,
    checks: [
      {
        id: "rollup",
        name: "Track counts",
        detail: "110 releases disagree",
        hint: "The counts and statuses in your library are out of date. Repairing recalculates them from each release's tracklist — nothing is downloaded, moved or deleted.",
        ok: false,
      },
      {
        id: "filed-tracks",
        name: "Filed tracks",
        detail: "2 without a file id",
        hint: "A filed track with no file is a half-written save: it cannot be opened or replaced.",
        ok: false,
      },
      {
        id: "stuck-hunts",
        name: "no hunt with nothing missing",
        detail: "0 releases hunting with nothing missing",
        hint: "A hunt whose wanted tracks are all filed should have ended.",
        ok: true,
      },
      {
        id: "stale-jobs",
        name: "no abandoned running jobs",
        detail: "0 running jobs past their lease",
        hint: "A run past its lease is reclaimed by the queue.",
        ok: true,
      },
      {
        id: "job-payloads",
        name: "job payloads are readable",
        detail: "0 jobs failed on an unreadable payload",
        hint: "A payload that cannot be decoded is a version mismatch.",
        ok: true,
      },
    ],
  }),
  clearFailedJobs: () => 0,
  getJobs: () => ({
    total: 8,
    failed: 4,
    running: 2,
    queued: 2,
    groups: [
      {
        state: "failed",
        severity: "warning",
        kind: "request_transfers",
        origin: "user",
        release: 2,
        releaseArtist: "Broadcast",
        releaseTitle: "Tender Buttons",
        count: 2,
        attempts: 5,
        maxAttempts: 5,
        lastError:
          'slskd refused: The Id field must be a positive integer. Request body: {"username":"vinyl-keeper","files":[{"filename":"Music\\\\Broadcast\\\\Tender Buttons\\\\01 - Michael A Grammar.flac","size":31457280}],"options":{"destination":"staging/2875-A1","externalId":"staging/2875-A1"}}',
        lastAttemptAt: 1_796_072_400_000,
        runAfter: 0,
      },
      {
        state: "failed",
        severity: "warning",
        kind: "request_transfers",
        origin: "auto",
        release: 3,
        releaseArtist: "Broadcast",
        releaseTitle: "The Noise Made by People",
        count: 1,
        attempts: 5,
        maxAttempts: 5,
        lastError:
          'slskd refused: The Id field must be a positive integer. Request body: {"username":"vinyl-keeper","files":[{"filename":"Music\\\\Broadcast\\\\The Noise Made by People\\\\01 - Long Was the Year.flac","size":29884416}],"options":{"destination":"staging/2875-A2","externalId":"staging/2875-A2"}}',
        lastAttemptAt: 1_796_071_600_000,
        runAfter: 0,
      },
      {
        state: "failed",
        severity: "warning",
        kind: "track_search",
        origin: "auto",
        release: 5,
        releaseArtist: "Theo Parrish",
        releaseTitle: "Ugly Edits Vol. 3",
        count: 1,
        attempts: 5,
        maxAttempts: 5,
        lastError:
          "No peer answered within the 30 s deadline. The track was searched by title, artist, and length.",
        lastAttemptAt: 1_796_070_800_000,
        runAfter: 0,
      },
      {
        state: "running",
        severity: "none",
        kind: "release_search",
        origin: "user",
        release: 7,
        releaseArtist: "Moodymann",
        releaseTitle: "Silentintroduction",
        count: 1,
        attempts: 1,
        maxAttempts: 3,
        lastError: null,
        lastAttemptAt: 1_796_072_900_000,
        runAfter: 0,
      },
      {
        state: "running",
        severity: "none",
        kind: "file_track",
        origin: "auto",
        release: 9,
        releaseArtist: "Stereolab",
        releaseTitle: "Dots and Loops",
        count: 1,
        attempts: 1,
        maxAttempts: 3,
        lastError: null,
        lastAttemptAt: 1_796_073_100_000,
        runAfter: 0,
      },
      {
        state: "queued",
        severity: "none",
        kind: "track_search",
        origin: "auto",
        release: 11,
        releaseArtist: "Kerri Chandler",
        releaseTitle: "Bigga Mix",
        count: 1,
        attempts: 0,
        maxAttempts: 3,
        lastError: null,
        lastAttemptAt: null,
        runAfter: 1_796_074_000_000,
      },
      {
        state: "queued",
        severity: "none",
        kind: "discogs_sync",
        origin: "background",
        release: null,
        releaseArtist: null,
        releaseTitle: null,
        count: 1,
        attempts: 0,
        maxAttempts: 1,
        lastError: null,
        lastAttemptAt: null,
        runAfter: 1_796_075_000_000,
      },
    ],
  }),
  getLive: () => ({
    activity: {
      searching: 2,
      waiting: 111,
      downloading: 3,
      queuedAtPeer: 9,
      stoppedLastHour: 3,
      peersSkipped: 11,
    },
    slots: [
      { release: 2, artist: "Broadcast", title: "Tender Buttons", track: null },
      { release: 5, artist: "Theo Parrish", title: "Ugly Edits Vol. 3", track: "A2" },
    ],
    entries: [
      {
        at: "1700000000000",
        release: 2,
        artist: "Broadcast",
        title: "Tender Buttons",
        area: "search",
        level: "info",
        text: 'Searched the release for "broadcast tender buttons": 2 found',
      },
      {
        at: "1699999000000",
        release: 5,
        artist: "Theo Parrish",
        title: "Ugly Edits Vol. 3",
        area: "download",
        level: "warn",
        text: "Track A2 moved from peer-a to peer-b",
      },
    ],
  }),
  searchDiscogs: () => [],
  lookupSoulseek: () => ({
    searchId: 1,
    query: "",
    catalog: null,
    suggestions: [],
    hidden: 0,
    peers: 0,
    files: 0,
  }),
  downloadSuggestion: () => 1,
  paletteHits: () => [],
  saveAutoScope: () => onboarded,
  savePreferences: () => onboarded,
  saveSchedule: () => ({
    searchOn: true,
    transferOn: false,
    includeWantlist: false,
    paused: null,
    schedule: { startMinute: 0, endMinute: 0, days: [true, true, true, true, true, true, true] },
    hunts: 12,
    downloads: 4,
  }),
  cancelTransfers: () => null,
});

const queryClient = createQueryClient();
const router = createAppRouter(queryClient, createWebHashHistory());
await bridgeNotices(queryClient, router);
createApp(App).use(VueQueryPlugin, { queryClient }).use(router).mount("#app");
