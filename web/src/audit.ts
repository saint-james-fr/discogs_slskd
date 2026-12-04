/**
 * Browser harness for the UI audit: renders any page with seeded data, no Tauri.
 *
 * `mockCommands` installs handlers through Tauri's `mockIPC`, which only needs `window.__TAURI_INTERNALS__` — plain
 * JS, so the real components, routes and query layer all run unchanged in a browser. That is the point: what this
 * renders is what the app renders, not an approximation of it.
 *
 * Dev-only. It is a separate HTML entry (`audit.html`) that the bundler never includes in the app, because nothing in
 * `main.ts` imports it.
 *
 * Usage: `cd web && yarn dev` → http://127.0.0.1:5273/audit.html#/library, /settings, /release/7, …
 */
import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp } from "vue";
import { createWebHashHistory } from "vue-router";

import App from "@/app/App.vue";
import { bridgeNotices } from "@/app/notices";
import { createQueryClient } from "@/app/queries";
import { createAppRouter } from "@/app/router";
import { onboarded, page, row } from "@/app/testing";
import type {
  CandidateDto,
  MaintenanceDto,
  ReleaseRow,
  ReleaseView,
  SettingsDto,
  TrackRow,
} from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";
import "./shared/ui/tokens.css";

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
  artists.map(([artist, title, year], index) => {
    const status = statuses[index % statuses.length] ?? "not_hunted";
    const wanted = 3 + (index % 9);
    // Enough of each state that the bar has something to say at every status: done, ready, moving, left to find.
    const filed = status === "complete" ? wanted : status === "not_hunted" ? 0 : 1;
    const downloading = status === "transferring" ? Math.min(2, wanted - filed) : 0;
    // One candidates row is all green, so the Hunt page's all-green tab and its Download verb are in the audit.
    const candidatesAllGreen = status === "candidates_found" && index % 5 === 2;
    const found =
      status === "candidates_found"
        ? Math.max(0, wanted - filed - (candidatesAllGreen ? 0 : 2))
        : status === "hunting"
          ? Math.max(0, wanted - filed - 3)
          : 0;
    const remaining = Math.max(0, wanted - filed - downloading - found);
    return row({
      id: index + 1,
      artist: String(artist),
      title: String(title),
      year: Number(year),
      scope: index === 9 ? "wantlist" : index === 11 ? "other" : "collection",
      status,
      hunting: status === "hunting" || status === "candidates_found",
      wanted,
      filed,
      progress: { filed, found, downloading, remaining, unwanted: 2 },
    });
  });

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
  filedPath: null,
  huntMisses: null,
  nextSearchAt: null,
  retryAttempts: null,
  nextRetryAt: null,
  planAvailability: null,
  ...overrides,
});

const TENDER_TITLES = [
  "Paper Girl",
  "Microscopic",
  "Black Cat",
  "Where Youth and Laughter Go",
  "Arc of a Journey",
  "Tender Buttons",
  "Black Cat (Reprise)",
  "Bit 1",
  "Bit 2",
  "Bit 3",
  "The Book Lovers",
  "Come On Let's Go",
  "Rough Sleep",
  "The Noise Made by People",
  "Look Outside",
  "Until Then",
  "Corporeal",
  "Unchanging Window",
  "Minus Two",
  "Pendulum",
];
const ALL_TRACKS = TENDER_TITLES.map((_, index) => index);

type SourceFile = NonNullable<ReleaseView["candidates"][number]["tracks"][number]>;

const fileFor = (directory: string, index: number, tier: CandidateDto["tier"]): SourceFile => {
  const extension = tier === "wav" ? "wav" : tier === "flac" || tier === "alac" ? "flac" : "mp3";
  const lossless = extension !== "mp3";
  return {
    path: `${directory}\\${String(index + 1).padStart(2, "0")} ${TENDER_TITLES[index] ?? "Track"}.${extension}`,
    size:
      extension === "wav" ? 78_000_000 : lossless ? 31_000_000 : tier === "mp3_low" ? 5_800_000 : 9_600_000,
    extension,
    bitRate: lossless ? null : tier === "mp3_low" ? 192 : 320,
    bitDepth: extension === "wav" ? 24 : lossless ? 16 : null,
    sampleRate: extension === "wav" ? 48_000 : lossless ? 44_100 : null,
    lengthSecs: 200,
  };
};

const sourceOf = (
  peer: string,
  directory: string,
  tier: CandidateDto["tier"],
  holds: readonly number[],
  overrides: Partial<CandidateDto> = {},
): CandidateDto => {
  const tracks = TENDER_TITLES.map((_, index) =>
    holds.includes(index) ? fileFor(directory, index, tier) : null,
  );
  const extras = overrides.extras ?? 0;
  return {
    peer,
    directory,
    foundBy: { kind: "release_search" },
    tier,
    check: "clean",
    flaggedFiles: 0,
    files: holds.length + extras,
    covers: tracks.map((file) => file !== null),
    tracks,
    extras,
    verified: tracks.map((file) => file !== null),
    belowFloor: false,
    partial: false,
    freeSlot: true,
    uploadSpeed: 320_000,
    queueLength: 0,
    queueBurns: 0,
    ...overrides,
  };
};

const pickFrom = (candidate: CandidateDto, index: number) => {
  const file = candidate.tracks[index];
  if (!file) {
    throw new Error(`the audit fixture has no file for track ${String(index)} on ${candidate.peer}`);
  }
  return {
    position: `A${String(index + 1)}`,
    peer: candidate.peer,
    directory: candidate.directory,
    remotePath: file.path,
    file,
    verified: true,
  };
};

/** One release with a deep source list, so the pane is judged against twelve folders rather than two. */
const releaseView = (id: number): ReleaseView => {
  const wav = sourceOf(
    "wav-archive",
    "Music\\Broadcast\\Tender Buttons [wav]",
    "wav",
    [2, 3, 4, 6, 7, 12, 13, 14],
    {
      freeSlot: false,
      uploadSpeed: 110_000,
      queueLength: 3,
      extras: 2,
    },
  );
  const vinyl = sourceOf(
    "vinyl-keeper",
    "Music\\Broadcast\\Tender Buttons",
    "flac",
    [0, 1, 2, 3, 4, 6, 7, 9, 10, 12, 13, 14, 15, 16],
  );
  const vault = sourceOf(
    "flac-vault",
    "Music\\Broadcast\\Tender Buttons [24-96]",
    "flac",
    [9, 10, 11, 17, 18, 19],
    {
      uploadSpeed: 80_000,
    },
  );
  const mp3 = sourceOf("mp3-complete", "Music\\Broadcast\\Tender Buttons [mp3]", "mp3_320", ALL_TRACKS, {
    belowFloor: true,
    check: "unverified",
    freeSlot: false,
    queueLength: 12,
    uploadSpeed: 90_000,
  });
  const lounge = sourceOf(
    "lossless-lounge",
    "Music\\Broadcast\\Tender Buttons [lossless]",
    "flac",
    [2, 3, 4, 6, 7, 9],
    {
      uploadSpeed: 40_000,
      queueLength: 40,
    },
  );
  const suspect = sourceOf(
    "flac-partial-2019",
    "Music\\Broadcast\\Tender Buttons [2019]",
    "flac",
    [1, 2, 5, 6],
    {
      check: "suspect",
      flaggedFiles: 2,
    },
  );
  const burned = sourceOf(
    "vinyl-ripper-77",
    "Music\\Broadcast\\Tender Buttons [rip]",
    "flac",
    [0, 1, 3, 4, 9, 10],
    {
      queueBurns: 2,
      freeSlot: false,
    },
  );
  const low = sourceOf("tape-deck", "Music\\Broadcast\\Tender Buttons [tape]", "mp3_low", ALL_TRACKS, {
    belowFloor: true,
  });
  const sam = sourceOf(
    "soulseek-sam",
    "Music\\Broadcast\\Tender Buttons [sam]",
    "flac",
    [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11],
    {
      queueLength: 40,
      freeSlot: false,
      uploadSpeed: 30_000,
    },
  );
  const oldSchool = sourceOf(
    "old-school",
    "Music\\Broadcast\\Tender Buttons [320]",
    "mp3_320",
    [2, 3, 4, 6, 7, 9, 10],
    { belowFloor: true },
  );
  const digger = sourceOf("digger", "Music\\Broadcast\\Tender Buttons [dig]", "flac", [0, 5, 11, 19], {
    uploadSpeed: 800_000,
  });
  const radio = sourceOf("radio-rip", "Music\\Broadcast\\Tender Buttons [radio]", "mp3_low", ALL_TRACKS, {
    belowFloor: true,
    check: "unverified",
  });
  const candidates = [wav, vinyl, vault, mp3, lounge, suspect, burned, low, sam, oldSchool, digger, radio];

  const picks = [
    ...[2, 3, 4, 6, 7, 12, 13, 14].map((index) => pickFrom(wav, index)),
    ...[9, 10, 15, 16].map((index) => pickFrom(vinyl, index)),
    ...[11, 17, 18, 19].map((index) => pickFrom(vault, index)),
  ];

  const tracks = TENDER_TITLES.map((title, index) =>
    track(`A${String(index + 1)}`, title, {
      filed: index === 0 || index === 5,
      wanted: index !== 8,
      retryAttempts: index === 10 ? 2 : null,
      nextRetryAt: index === 10 ? Date.now() + 3_600_000 : null,
    }),
  );

  return {
    release: row({
      id,
      artist: "Broadcast",
      title: "Tender Buttons",
      year: 2005,
      status: "candidates_found",
      hunting: true,
      wanted: 19,
      filed: 2,
      progress: { filed: 2, found: 15, downloading: 1, remaining: 1, unwanted: 1 },
    }),
    genres: ["Electronic", "House"],
    styles: ["Deep House", "Techno"],
    label: "Warp Records",
    catalogNumber: "WARP 123",
    format: 'Vinyl, 12", EP',
    coverUrl: null, // null on purpose: the release hero's placeholder is what the audit needs to show.
    discogsUrl: "https://www.discogs.com/release/1001",
    libraryFolder: "/tmp/library/Broadcast - Tender Buttons",
    tracks,
    plan: {
      picks,
      leftOut: [],
      totalBytes: picks.reduce((total, pick) => total + (pick.file.size ?? 0), 0),
    },
    candidates,
    lastSearch: { at: 1_700_000_000_000, query: "broadcast tender buttons", found: 12 },
    activeTransfers: [
      {
        position: "A2",
        peer: "vinyl-keeper",
        state: { kind: "in_progress", bytes: 12_000_000 },
        bytesPerSecond: 2_400_000,
        expectedSize: 31_000_000,
      },
    ],
    primary: { kind: "download", label: `Download ${String(picks.length)}` },
    timeline: [
      { kind: "entry", at: 1_700_000_000_000, what: "hunt_started", line: "hunting" },
      {
        kind: "entry",
        at: 1_699_999_000_000,
        what: "searched",
        line: 'searched "broadcast tender buttons", 12 found',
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
    ],
  };
};

/** The harness starts at a FLAC floor so the three badge bands are all on screen; the settings page can change it. */
let auditSettings: SettingsDto = {
  ...onboarded,
  preferences: { ...onboarded.preferences, qualityFloor: "flac" },
};

/** The Auto page autosaves, so the audit has to remember the window it was given, not replay a fixed one. */
let auditAutoSchedule = { startMinute: 0, endMinute: 0, days: [true, true, true, true, true, true, true] };

/**
 * One complete maintenance scan, so the audit can judge every lane — the shared row's compact variant, its pick slot,
 * and the page-owned column grids — without a daemon or a real library.
 */
const maintenanceView: MaintenanceDto = {
  health: {
    summary: {
      filed: 40,
      agree: 34,
      nameWrong: 2,
      titleWrong: 1,
      tagWrong: 1,
      noTitleTag: 0,
      disagree: 0,
      missingFile: 1,
      unreadable: 1,
    },
    rows: [
      {
        release: 1,
        artist: "Broadcast",
        album: "Tender Buttons",
        position: "A1",
        stored: "Paper Girl",
        tagTitle: "Paper Girl",
        tagTrack: "A1",
        file: "01 Paper Girl.flac",
        path: "/music/library/Broadcast/Tender Buttons/01 Paper Girl.flac",
        class: "name_wrong",
      },
      {
        release: 1,
        artist: "Broadcast",
        album: "Tender Buttons",
        position: "A2",
        stored: "Black Cat",
        tagTitle: "Black Cat (Reprise)",
        tagTrack: "A2",
        file: "02 Black Cat.flac",
        path: "/music/library/Broadcast/Tender Buttons/02 Black Cat.flac",
        class: "tag_wrong",
      },
      {
        release: 2,
        artist: "Stereolab",
        album: "Dots and Loops",
        position: "B1",
        stored: "Rainbo Conversation",
        tagTitle: "Rainbo Conversation",
        tagTrack: "B1",
        file: "07 Rainbo Conversation.flac",
        path: "/music/library/Stereolab/Dots and Loops/07 Rainbo Conversation.flac",
        class: "title_wrong",
      },
      {
        release: 2,
        artist: "Stereolab",
        album: "Dots and Loops",
        position: "B2",
        stored: "Refractions in the Plastic Pulse",
        tagTitle: null,
        tagTrack: null,
        file: "08 Refractions in the Plastic Pulse.flac",
        path: "/music/library/Stereolab/Dots and Loops/08 Refractions in the Plastic Pulse.flac",
        class: "missing_file",
      },
      {
        release: 3,
        artist: "Burial",
        album: "Untrue",
        position: "A1",
        stored: "Archangel",
        tagTitle: "Archangel",
        tagTrack: "A1",
        file: "01 Archangel.flac",
        path: "/music/library/Burial/Untrue/01 Archangel.flac",
        class: "unreadable",
      },
    ],
    missingOnDisk: [
      {
        release: 3,
        position: "A2",
        title: "Near Dark",
        path: "/music/library/Burial/Untrue/02 Near Dark.flac",
      },
    ],
    untracked: [
      {
        release: 2,
        folder: "/music/library/Stereolab/Dots and Loops",
        path: "/music/library/Stereolab/Dots and Loops/09 Outtake.flac",
      },
    ],
    extraCopies: [
      {
        release: 2,
        folder: "/music/library/Stereolab/Dots and Loops",
        indexed: 8,
        onDisk: 10,
        untracked: 2,
        untrackedPaths: ["/music/library/Stereolab/Dots and Loops/09 Outtake.flac"],
      },
    ],
    duplicates: [
      {
        release: 3,
        title: "Etched Headplate",
        copies: 2,
        creditedVariant: false,
        copyPaths: [
          { position: "B1", path: "/music/library/Burial/Untrue/07 Etched Headplate.flac" },
          { position: "B1", path: "/music/library/Burial/Untrue/07 Etched Headplate (1).flac" },
        ],
      },
    ],
    orphanFolders: [
      {
        folder: "/music/library/Unfiled/Broadcast - Tender Buttons [rip]",
        paths: ["/music/library/Unfiled/Broadcast - Tender Buttons [rip]/01.flac"],
      },
    ],
    deleteLogPath: "/tmp/library-deletes.tsv",
    renameLogPath: "/tmp/library-renames.tsv",
    thumbs: [],
  },
  tagChanges: 2,
  deletions: 1,
  reportPath: "/tmp/maintenance.md",
  jsonPath: "/tmp/maintenance.json",
  canceled: false,
};

/** Two on-disk covers, so the artwork compare lanes have something to judge (and to tap through). */
const artSvg = (fill: string, letter: string) =>
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="${fill}"/><text x="200" y="250" font-size="180" text-anchor="middle" fill="#fff" font-family="sans-serif">${letter}</text></svg>`,
  );

mockCommands({
  // `#/setup?audit-onboarding=1` renders onboarding after it is done, so the setup screen can be audited too.
  getSettings: () =>
    location.hash.includes("audit-onboarding") ? { ...auditSettings, onboardingDone: false } : auditSettings,
  scanReleaseArtwork: () => ({
    variants: [
      {
        fingerprint: "cover-cover-jpg",
        thumbBase64: artSvg("#3b6ea5", "A"),
        previewBase64: artSvg("#3b6ea5", "A"),
        mime: "image/svg+xml",
        width: 1200,
        height: 1200,
        sources: ["cover_jpg" as const],
        positions: ["A1", "A2"],
      },
      {
        fingerprint: "cover-embedded",
        thumbBase64: artSvg("#a5643b", "B"),
        previewBase64: artSvg("#a5643b", "B"),
        mime: "image/svg+xml",
        width: 600,
        height: 600,
        sources: ["embedded" as const],
        positions: ["A3"],
      },
    ],
    scannedTracks: 19,
    totalTracks: 19,
    catalogCoverUrl: null,
    settled: false,
  }),
  applyDiscogsCoverArt: () => ({ embedded: 0, written: 19, skipped: 0, failed: 0 }),
  applyOnDiskArtworkVariant: () => ({ embedded: 19, written: 1, skipped: 0, failed: 0 }),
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
  }),
  getAuto: () => ({
    searchOn: true,
    transferOn: false,
    includeWantlist: false,
    paused: null,
    schedule: { ...auditAutoSchedule, days: [...auditAutoSchedule.days] },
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
  getAppInfo: () => ({ version: "0.1.0", dataDir: "/tmp/store", dev: null }),
  clearSearchQueue: () => ({ hunts: 0, transfers: 0, automationOff: false, failures: [] }),
  cancelAllDownloads: () => ({ hunts: 0, transfers: 0, automationOff: false, failures: [] }),
  stopAllAutomation: () => ({ hunts: 0, transfers: 0, automationOff: true, failures: [] }),
  repointLibraryRoot: () => 0,
  repointPreview: () => 0,
  cancelCleanup: () => undefined,
  listLibraryReports: () => [],
  clearLibraryReports: () => 0,
  saveReportCopy: () => "",
  readLibraryReport: () => "# Library report\n",
  readLibraryPathLog: () => "at\tpath\n",
  loadLibraryMaintenance: () => maintenanceView,
  libraryMaintenance: () => maintenanceView,
  applyLibraryMaintenance: () => ({
    releases: 0,
    tagChanges: 0,
    deletions: 0,
    reportPath: "/tmp/maintenance.md",
    jsonPath: "/tmp/maintenance.json",
    tagged: 0,
    deleted: 0,
    cleared: 0,
    canceled: false,
    failed: [],
  }),
  renameTrack: () => "",
  writeTrackTags: () => null,
  clearStaleFiled: () => null,
  fileLocalFile: () => null,
  deleteUntracked: () => null,
  deleteFiledTrack: () => null,
  removeTrack: () => null,
  deleteReleaseFiles: () => 1,
  adoptOrphanFolder: () => ({ release: 1, filed: 1, skipped: 0 }),
  dropDuplicateCopy: () => null,
  checkTracklist: () => ({
    stored: 8,
    discogs: 8,
    positionsMatch: true,
    titlesMatch: true,
    onlyInStore: [],
    onlyOnDiscogs: [],
  }),
  refreshTracklist: () => null,
  getLegacyStatus: () => ({ found: false, releases: 0, files: 0, hasEnv: false }),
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
  // One Discogs match, so the title field's link popover can be judged at phone width.
  searchDiscogs: () => [
    {
      discogs: 7,
      artist: "Broadcast",
      title: "Tender Buttons",
      year: 2005,
      label: "Warp Records",
      format: 'Vinyl, 12", EP',
      catalogNumber: "WARP123",
      thumbUrl: null,
    },
  ],
  // Two folders for one search, so the results list has a row to judge: one complete, one partial.
  lookupSoulseek: ({ artist, title }) => {
    const named = `${artist} ${title}`.trim() || "broadcast tender buttons";
    const tracks = TENDER_TITLES.slice(0, 14).map((track, index) => ({
      position: `A${String(index + 1)}`,
      title: track,
      durationSeconds: 200,
    }));
    return {
      searchId: 1,
      query: named,
      catalog: null,
      suggestions: [
        {
          rank: 1,
          peer: "vinyl-keeper",
          directory: "Music\\Broadcast\\Tender Buttons",
          name: "Tender Buttons",
          tier: "flac" as const,
          check: "clean" as const,
          files: 14,
          flaggedFiles: 0,
          covered: null,
          coverage: [],
          tracks,
        },
        {
          rank: 2,
          peer: "mp3-complete",
          directory: "Music\\Broadcast\\Tender Buttons [mp3]",
          name: "Tender Buttons [mp3]",
          tier: "mp3_320" as const,
          check: "unverified" as const,
          files: 20,
          flaggedFiles: 0,
          covered: null,
          coverage: [],
          tracks,
        },
      ],
      hidden: 0,
      peers: 3,
      files: 34,
    };
  },
  downloadSuggestion: () => 1,
  downloadPicks: () => null,
  paletteHits: ({ text }) => {
    const query = text.trim().toLowerCase();
    if (query === "") {
      return [];
    }
    const hits = [
      {
        kind: "release" as const,
        release: 2,
        artist: "Broadcast",
        title: "Tender Buttons",
        status: "candidates_found",
      },
      {
        kind: "track" as const,
        release: 2,
        artist: "Broadcast",
        title: "Tender Buttons",
        position: "A2",
        track: "Microscopic",
      },
      {
        kind: "track" as const,
        release: 2,
        artist: "Broadcast",
        title: "Tender Buttons",
        position: "A7",
        track: "Black Cat (Reprise)",
      },
      {
        kind: "release" as const,
        release: 5,
        artist: "Theo Parrish",
        title: "Ugly Edits Vol. 3",
        status: "complete",
      },
    ];
    return hits.filter((hit) =>
      `${hit.artist} ${hit.title} ${hit.kind === "track" ? hit.track : ""}`.toLowerCase().includes(query),
    );
  },
  saveAutoScope: ({ scope }) => {
    auditSettings = { ...auditSettings, autoScope: scope };
    return auditSettings;
  },
  savePreferences: ({ preferences }) => {
    auditSettings = { ...auditSettings, preferences };
    return auditSettings;
  },
  saveSchedule: ({ schedule }) => {
    auditAutoSchedule = { ...schedule, days: [...schedule.days] };
    return {
      searchOn: true,
      transferOn: false,
      includeWantlist: false,
      paused: null,
      schedule: { ...auditAutoSchedule, days: [...auditAutoSchedule.days] },
      hunts: 12,
      downloads: 4,
    };
  },
  cancelTransfers: () => null,
});

const queryClient = createQueryClient();
const router = createAppRouter(queryClient, createWebHashHistory());
await bridgeNotices(queryClient, router);
createApp(App).use(VueQueryPlugin, { queryClient }).use(router).mount("#app");
