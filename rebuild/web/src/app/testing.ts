import { VueQueryPlugin } from "@tanstack/vue-query";
import { render } from "@testing-library/vue";
import { createMemoryHistory, type RouterHistory } from "vue-router";

import type { LibraryPage, ReleaseRow, SettingsDto } from "@/shared/ipc";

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

export const onboarded: SettingsDto = {
  folders: { downloads: "/music/downloads", incomplete: "/music/incomplete", library: "/music/library" },
  discogsUsername: "collector",
  discogsConnected: true,
  soulseekUsername: "digger",
  soulseekPasswordSet: true,
  engine: { kind: "bundled" },
  externalKeySet: false,
  onboardingDone: true,
  preferences: { qualityFloor: null, autoSearch: false, autoTransfer: false },
};

export const freshInstall: SettingsDto = {
  folders: null,
  discogsUsername: null,
  discogsConnected: false,
  soulseekUsername: null,
  soulseekPasswordSet: false,
  engine: { kind: "bundled" },
  externalKeySet: false,
  onboardingDone: false,
  preferences: { qualityFloor: null, autoSearch: false, autoTransfer: false },
};

export const row = (overrides: Partial<ReleaseRow> = {}): ReleaseRow => ({
  id: 1,
  artist: "Broadcast",
  title: "Tender Buttons",
  year: 2005,
  thumbUrl: null,
  scope: "collection",
  status: "not_hunted",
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
