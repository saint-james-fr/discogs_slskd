import { VueQueryPlugin } from "@tanstack/vue-query";
import { render } from "@testing-library/vue";
import { createMemoryHistory, type RouterHistory } from "vue-router";

import type { EngineStatusDto, LibraryPage, QualityTierDto, ReleaseRow, SettingsDto } from "@/shared/ipc";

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

export const TIER_ORDER: QualityTierDto[] = ["wav", "flac", "alac", "mp3_320", "mp3_low", "other"];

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
  preferences: { qualityFloor: null, tierOrder: TIER_ORDER, autoSearch: false, autoTransfer: false },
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
  preferences: { qualityFloor: null, tierOrder: TIER_ORDER, autoSearch: false, autoTransfer: false },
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

export const page = (rows: ReleaseRow[], total = rows.length): LibraryPage => ({
  rows,
  total,
  facets: {
    scopes: [{ value: "collection", count: total }],
    statuses: [{ value: "not_hunted", count: total }],
    genres: [{ value: "Electronic", count: total }],
    decades: [{ value: { kind: "of", start: 2000 }, count: total }],
  },
});

export const engineReady: EngineStatusDto = {
  ready: true,
  severity: "ok",
  detail: "Soulseek is connected and signed in.",
  listenPort: 50300,
};

/** Command mocks for a page inside the shell: onboarded settings and a ready engine unless the test says otherwise. */
export const mockApp = (handlers: Parameters<typeof mockCommands>[0] = {}) => {
  mockCommands({ getSettings: () => onboarded, getEngineStatus: () => engineReady, ...handlers });
};
