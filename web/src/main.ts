import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp, h, type Component } from "vue";
import { createWebHashHistory } from "vue-router";

import AccountSetupView from "./app/AccountSetupView.vue";
import App from "./app/App.vue";
import LoginView from "./app/LoginView.vue";
import { authStatus, inBrowser, signedIn } from "./app/auth";
import { bridgeNotices } from "./app/notices";
import { registerPwa } from "./app/pwa";
import { createQueryClient } from "./app/queries";
import { createAppRouter } from "./app/router";
// The design system's one CSS entry: Tailwind theme + utilities, then base.css in the base layer.
import "./shared/ui/tokens.css";

const mountGuest = (view: Component, props: Record<string, unknown>) => {
  createApp({ render: () => h(view, props) }).mount("#app");
};

const mount = () => {
  const queryClient = createQueryClient();
  // Hash history: the bundled app serves one file, so a reload on /#/release/12 still finds it.
  const router = createAppRouter(queryClient, createWebHashHistory());
  return { queryClient, router };
};

registerPwa();

// In a browser the daemon may want a password first. Asking before anything renders keeps the app from firing a
// page's worth of refused queries behind a login form. A deployed first start is signed in as the bootstrap
// admin/admin; the setup screen takes the app's place until the user has chosen their own credentials.
if (inBrowser() && !(await signedIn())) {
  mountGuest(LoginView, {
    onSignedIn: () => {
      window.location.reload();
    },
  });
} else if (inBrowser() && (await authStatus().catch(() => null))?.defaultAccount === true) {
  mountGuest(AccountSetupView, {
    onDone: () => {
      window.location.reload();
    },
  });
} else {
  window.addEventListener("session-expired", () => {
    window.location.reload();
  });
  const { queryClient, router } = mount();
  // Listening before the first query runs, so no change between that fetch and the listener goes unseen. The router
  // is passed in because the menu asks for a page through this same notice stream.
  await bridgeNotices(queryClient, router);
  createApp(App).use(VueQueryPlugin, { queryClient }).use(router).mount("#app");
}
