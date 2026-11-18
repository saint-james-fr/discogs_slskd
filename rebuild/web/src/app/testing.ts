import { VueQueryPlugin } from "@tanstack/vue-query";
import { render } from "@testing-library/vue";
import { createMemoryHistory, type RouterHistory } from "vue-router";

import type {
  AutoView,
  EngineStatusDto,
  LibraryPage,
  NeedsYouView,
  ReleaseRow,
  SettingsDto,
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
  const unlisten = await bridgeNotices(queryClient);
  trackNoticeBridge(unlisten);
  const router = createAppRouter(queryClient, history);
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
    decades: [{ value: { kind: "of" as const, start: 2000 }, count: total }],
  };
};

export const page = (rows: ReleaseRow[], total = rows.length): LibraryPage => ({
  rows,
  total,
  facets: facetCounts(rows, total),
});

export const engineReady: EngineStatusDto = {
  ready: true,
  severity: "ok",
  detail: "Soulseek is connected and signed in.",
  listenPort: 50300,
};

/** A Needs you view with nothing waiting: the default, so a test only says what it is about. */
export const needsYouEmpty: NeedsYouView = {
  rows: [],
  badge: 0,
  cantFile: 0,
  underYourFloor: 0,
  notFoundYet: 0,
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

/** Command mocks for a page inside the shell: onboarded settings and a ready engine unless the test says otherwise. */
export const mockApp = (handlers: Parameters<typeof mockCommands>[0] = {}) => {
  mockCommands({
    getSettings: () => onboarded,
    getEngineStatus: () => engineReady,
    getNeedsYou: () => needsYouEmpty,
    getAuto: () => autoIdle,
    getHandling: () => [],
    repointLibraryRoot: () => 0,
    retagAndRename: () => ({ wouldMove: 0, alreadyNamed: 0, examples: [], moved: 0, failed: [] }),
    findDuplicates: () => [],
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
    }),
    getDiagnostics: () => ({ ok: true, checks: [], jobs: [] }),
    cancelTransfers: () => null,
    searchDiscogs: () => [],
    recentManualSearches: () => [],
    paletteHits: () => [],
    ...handlers,
  });
};
