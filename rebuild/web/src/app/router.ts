import type { QueryClient } from "@tanstack/vue-query";
import { nextTick } from "vue";
import { createRouter, type RouterHistory } from "vue-router";

import AutoPage from "@/features/auto/AutoPage.vue";
import DiagnosticsPage from "@/features/diagnostics/DiagnosticsPage.vue";
import StatisticsPage from "@/features/diagnostics/StatisticsPage.vue";
import HelpPage from "@/features/help/HelpPage.vue";
import SettingsPage from "@/features/settings/SettingsPage.vue";
import LibraryList from "@/features/library/LibraryList.vue";
import ManualSearchPage from "@/features/manual/ManualSearchPage.vue";
import NeedsYouPage from "@/features/needs-you/NeedsYouPage.vue";
import SetupPage from "@/features/onboarding/SetupPage.vue";
import ReleasePage from "@/features/release/ReleasePage.vue";
import TransfersPage from "@/features/transfers/TransfersPage.vue";

import AppShell from "./AppShell.vue";
import { settingsQuery } from "./queries";

/** `/setup` until onboarding is done (1.1); the library and release pages inside the shell after. */
export const createAppRouter = (client: QueryClient, history: RouterHistory) => {
  const router = createRouter({
    history,
    // Back and forward return where the user was; a new page or list page starts at the top.
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the replacement is still in vue-router/experimental
    scrollBehavior: (to, from, saved) =>
      saved ?? (to.path !== from.path || to.query.page !== from.query.page ? { top: 0 } : false),
    routes: [
      { path: "/setup", name: "setup", component: SetupPage },
      {
        path: "/",
        component: AppShell,
        children: [
          { path: "", redirect: { name: "library" } },
          { path: "library", name: "library", component: LibraryList },
          {
            path: "release/:id(\\d+)",
            name: "release",
            component: ReleasePage,
            props: (route) => ({ releaseId: Number(route.params.id) }),
          },
          { path: "transfers", name: "transfers", component: TransfersPage },
          { path: "needs-you", name: "needs-you", component: NeedsYouPage },
          { path: "auto", name: "auto", component: AutoPage },
          { path: "search", name: "manual-search", component: ManualSearchPage },
          { path: "statistics", name: "statistics", component: StatisticsPage },
          { path: "diagnostics", name: "diagnostics", component: DiagnosticsPage },
          { path: "help", name: "help", component: HelpPage },
          { path: "settings", name: "settings", component: SettingsPage },
        ],
      },
      { path: "/:unknown(.*)*", redirect: { name: "library" } },
    ],
  });

  router.beforeEach(async (to) => {
    const settings = await client.query(settingsQuery).catch(() => undefined);
    if (settings === undefined) {
      // The store didn't answer. Setup says so; inside the shell the window would be a list of failures.
      return to.name === "setup" ? true : { name: "setup" };
    }
    if (!settings.onboardingDone && to.name !== "setup") {
      return { name: "setup" };
    }
    if (settings.onboardingDone && to.name === "setup") {
      return { name: "library" };
    }
    return true;
  });

  // A new page moves focus to its title (or the content while it loads), so screen readers announce it.
  router.afterEach(async (to, from, failure) => {
    if (failure || from.matched.length === 0 || to.path === from.path) {
      return;
    }
    await nextTick();
    const target = document.querySelector<HTMLElement>("h1[tabindex]") ?? document.querySelector("main");
    target?.focus({ preventScroll: true });
  });

  return router;
};
