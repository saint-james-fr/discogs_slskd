import { VueQueryPlugin } from "@tanstack/vue-query";
import { render } from "@testing-library/vue";
import { createMemoryHistory, type RouterHistory } from "vue-router";

import type {
  AutoView,
  ConnectionDto,
  EngineStatusDto,
  LibraryPage,
  NeedsYouView,
  ReleaseRow,
  RunningDto,
  SettingsDto,
  StoppedDto,
} from "@/shared/ipc";
import { TIERS } from "@/shared/quality-tier";

import { mockCommands } from "@/shared/ipc/testing";

import App from "./App.vue";
import { trackNoticeBridge } from "./testing-bridges";
import { bridgeNotices } from "./notices";
import { createQueryClient } from "./queries";
import { createAppRouter } from "./router";

/** The whole app at `path`, as `main.ts` builds it but on an in-memory history unless given another. Install
 * command mocks first. */
export const renderApp = async (path: string, history: RouterHistory = createMemoryHistory()) => {
  const queryClient = createQueryClient();
  const router = createAppRouter(queryClient, history);
  const unlisten = await bridgeNotices(queryClient, router);
  trackNoticeBridge(unlisten);
  await router.push(path);
  render(App, { global: { plugins: [[VueQueryPlugin, { queryClient }], router] } });
  return { router, queryClient };
};

export const TIER_ORDER = [...TIERS];

export const onboarded: SettingsDto = {
  folders: { downloads: "/music/downloads", incomplete: "/music/incomplete", library: "/music/library" },
  discogsUsername: "collector",
  discogsConnected: true,
  soulseekUsername: "digger",
  soulseekPasswordSet: true,
  soulseekReady: true,
  engine: { kind: "bundled" },
  externalKeySet: false,
  onboardingDone: true,
  autoScope: null,
  preferences: {
    qualityFloor: null,
    tierOrder: TIER_ORDER,
    autoSearch: false,
    autoTransfer: false,
    autoIncludeWantlist: false,
    queueWaitMinutes: 5,
  },
};

export const freshInstall: SettingsDto = {
  folders: null,
  discogsUsername: null,
  discogsConnected: false,
  soulseekUsername: null,
  soulseekPasswordSet: false,
  soulseekReady: false,
  engine: { kind: "bundled" },
  externalKeySet: false,
  onboardingDone: false,
  autoScope: null,
  preferences: {
    qualityFloor: null,
    tierOrder: TIER_ORDER,
    autoSearch: false,
    autoTransfer: false,
    autoIncludeWantlist: false,
    queueWaitMinutes: 5,
  },
};

export const row = (overrides: Partial<ReleaseRow> = {}): ReleaseRow => ({
  id: 1,
  artist: "Broadcast",
  title: "Tender Buttons",
  year: 2005,
  thumbUrl: null,
  scope: "collection",
  status: "not_hunted",
  hunting: false,
  search: "idle",
  wanted: 3,
  filed: 0,
  progress: { filed: 0, found: 0, downloading: 0, remaining: 3, unwanted: 0 },
  ...overrides,
});

const facetCounts = (rows: ReleaseRow[], total: number) => {
  const countBy = <T extends string>(value: (row: ReleaseRow) => T) => {
    const counts = new Map<T, number>();
    for (const row of rows) {
      const key = value(row);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()].map(([value, count]) => ({ value, count }));
  };
  return {
    scopes: countBy((row) => row.scope),
    statuses: countBy((row) => row.status),
    genres: [{ value: "Electronic", count: total }],
    styles: [{ value: "IDM", count: total }],
    decades: [{ value: { kind: "of" as const, start: 2000 }, count: total }],
  };
};

export const page = (rows: ReleaseRow[], total = rows.length): LibraryPage => ({
  rows,
  total,
  facets: facetCounts(rows, total),
});

const engineReady: EngineStatusDto = {
  ready: true,
  severity: "ok",
  detail: "Soulseek is connected and signed in.",
  listenPort: 50300,
};

/** A Needs you view with nothing waiting: the default, so a test only says what it is about. */
export const needsYouEmpty: NeedsYouView = {
  rows: [],
  badge: 0,
};

/** The auto stages with nothing waiting: the default for a test that is not about them. */
export const autoIdle: AutoView = {
  searchOn: false,
  transferOn: false,
  includeWantlist: false,
  paused: "both_stages_off",
  schedule: { startMinute: 0, endMinute: 0, days: [true, true, true, true, true, true, true] },
  hunts: 0,
  downloads: 0,
};

/** The connections table with everything healthy: a test about something else should not have to say so. */
const connectionsOk: ConnectionDto[] = [
  { name: "Soulseek engine", link: "ok", detail: "Soulseek is connected and signed in." },
  { name: "Inbound port", link: "ok", detail: "Reachable from outside (port 50300)." },
  { name: "Folders", link: "ok", detail: "Downloads /music/downloads, library /music/library." },
];

/** Nothing running: the danger zone's disabled state, which is the default a test is not about. */
export const nothingRunning: RunningDto = {
  hunts: 0,
  transfers: 0,
  autoSearch: false,
  autoTransfer: false,
};

/** An action that found nothing to stop. */
export const stopped = (overrides: Partial<StoppedDto> = {}): StoppedDto => ({
  hunts: 0,
  transfers: 0,
  automationOff: false,
  failures: [],
  ...overrides,
});

/** Command mocks for a page inside the shell: onboarded settings and a ready engine unless the test says otherwise. */
export const mockApp = (handlers: Parameters<typeof mockCommands>[0] = {}) => {
  mockCommands({
    getSettings: () => onboarded,
    getEngineStatus: () => engineReady,
    listReleases: () => page([]),
    listActiveTransfers: () => [],
    getNeedsYou: () => needsYouEmpty,
    getAuto: () => autoIdle,
    getHandling: () => [],
    getConnections: () => connectionsOk,
    getRunning: () => nothingRunning,
    getAppInfo: () => ({ version: "3.4.0", dataDir: "/tmp/store", dev: null }),
    checkForUpdate: () => ({
      status: "up_to_date",
      current: "3.4.0",
      latest: "3.4.0",
      notesUrl: null,
      action: null,
      detail: null,
    }),
    getLegacyStatus: () => ({ found: false, releases: 0, files: 0, hasEnv: false }),
    clearSearchQueue: () => stopped(),
    cancelAllDownloads: () => stopped(),
    stopAllAutomation: () => stopped(),
    repointLibraryRoot: () => 0,
    repointPreview: () => 0,
    cancelCleanup: () => undefined,
    listLibraryReports: () => [],
    clearLibraryReports: () => 0,
    saveReportCopy: () => "",
    readLibraryReport: () => "# Library report\n",
    readLibraryPathLog: () => "at\tpath\n",
    renameTracks: () => ({ done: [], failed: [], logError: null }),
    fileTracks: () => ({ done: [], failed: [], logError: null }),
    saveLibraryReport: () => ({
      markdown: "/tmp/library-report.md",
      json: "/tmp/library-report.json",
    }),
    fileLocalFile: () => null,
    deleteUntracked: () => null,
    renameTrack: () => "",
    clearStaleFiled: () => null,
    adoptOrphanFolder: () => ({ release: 1, filed: 1, skipped: 0 }),
    dropDuplicateCopy: () => null,
    writeTrackTags: () => null,
    loadLibraryMaintenance: () => ({
      health: {
        summary: {
          filed: 0,
          agree: 0,
          nameWrong: 0,
          titleWrong: 0,
          tagWrong: 0,
          noTitleTag: 0,
          disagree: 0,
          missingFile: 0,
          unreadable: 0,
        },
        rows: [],
        missingOnDisk: [],
        untracked: [],
        extraCopies: [],
        duplicates: [],
        orphanFolders: [],
        deleteLogPath: "/tmp/library-deletes.tsv",
        renameLogPath: "/tmp/library-renames.tsv",
        thumbs: [],
      },
      tagChanges: 0,
      deletions: 0,
      reportPath: "/tmp/maintenance.md",
      jsonPath: "/tmp/maintenance.json",
      canceled: false,
    }),
    libraryMaintenance: () => ({
      health: {
        summary: {
          filed: 0,
          agree: 0,
          nameWrong: 0,
          titleWrong: 0,
          tagWrong: 0,
          noTitleTag: 0,
          disagree: 0,
          missingFile: 0,
          unreadable: 0,
        },
        rows: [],
        missingOnDisk: [],
        untracked: [],
        extraCopies: [],
        duplicates: [],
        orphanFolders: [],
        deleteLogPath: "/tmp/library-deletes.tsv",
        renameLogPath: "/tmp/library-renames.tsv",
        thumbs: [],
      },
      tagChanges: 0,
      deletions: 0,
      reportPath: "/tmp/maintenance.md",
      jsonPath: "/tmp/maintenance.json",
      canceled: false,
    }),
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
    checkTracklist: () => ({
      stored: 0,
      discogs: 0,
      positionsMatch: true,
      titlesMatch: true,
      onlyInStore: [],
      onlyOnDiscogs: [],
    }),
    refreshTracklist: () => null,
    getStatistics: () => ({
      accounting: {
        inLibrary: 0,
        notHunted: 0,
        searchedNoMatch: 0,
        waitingOnYou: 0,
        working: 0,
        total: 0,
      },
      funnel: [],
      byScope: [],
      filedTracks: 0,
      failedTransfers: 0,
      searched: 0,
      genres: [],
      enrichment: { total: 0, withGenres: 0, withCover: 0, withDiscogs: 0 },
      failures: [],
    }),
    getDiagnostics: () => ({ ok: true, checks: [] }),
    getJobs: () => ({ total: 0, failed: 0, running: 0, queued: 0, groups: [] }),
    clearFailedJobs: () => 0,
    getLive: () => ({
      activity: {
        searching: 0,
        waiting: 0,
        downloading: 0,
        queuedAtPeer: 0,
        stoppedLastHour: 0,
        peersSkipped: 0,
      },
      slots: [],
      entries: [],
    }),
    cancelTransfers: () => null,
    searchDiscogs: () => [],
    lookupSoulseek: () => ({
      searchId: 0,
      query: "",
      catalog: null,
      suggestions: [],
      hidden: 0,
      peers: 0,
      files: 0,
    }),
    downloadSuggestion: () => 1,
    paletteHits: () => [],
    scanReleaseArtwork: () => ({
      variants: [],
      scannedTracks: 0,
      totalTracks: 0,
      catalogCoverUrl: null,
      settled: false,
    }),
    ...handlers,
  });
};
