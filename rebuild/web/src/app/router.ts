import type { QueryClient } from "@tanstack/vue-query";
import { createRouter, type RouterHistory } from "vue-router";

import LibraryList from "@/features/library/LibraryList.vue";
import SetupPage from "@/features/onboarding/SetupPage.vue";
import ReleasePage from "@/features/release/ReleasePage.vue";

import AppShell from "./AppShell.vue";
import { settingsQuery } from "./queries";

/** `/setup` until onboarding is done (1.1); the library and release pages inside the shell after. */
export const createAppRouter = (client: QueryClient, history: RouterHistory) => {
  const router = createRouter({
    history,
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
        ],
      },
      { path: "/:unknown(.*)*", redirect: { name: "library" } },
    ],
  });

  router.beforeEach(async (to) => {
    const settings = await client.query(settingsQuery).catch(() => undefined);
    if (settings === undefined) {
      // The store didn't answer; the page shows its own error rather than a blank window.
      return true;
    }
    if (!settings.onboardingDone && to.name !== "setup") {
      return { name: "setup" };
    }
    if (settings.onboardingDone && to.name === "setup") {
      return { name: "library" };
    }
    return true;
  });

  return router;
};
