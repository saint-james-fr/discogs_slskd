import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp, h } from "vue";
import { createWebHashHistory } from "vue-router";

import App from "./app/App.vue";
import LoginView from "./app/LoginView.vue";
import { inBrowser, signedIn } from "./app/auth";
import { bridgeNotices } from "./app/notices";
import { createQueryClient } from "./app/queries";
import { createAppRouter } from "./app/router";
import "./shared/ui/tokens.css";
import "./shared/ui/base.css";

const mount = () => {
  const queryClient = createQueryClient();
  // Hash history: the bundled app serves one file, so a reload on /#/release/12 still finds it.
  const router = createAppRouter(queryClient, createWebHashHistory());
  return { queryClient, router };
};

// In a browser the daemon may want a password first. Asking before anything renders keeps the app from firing a
// page's worth of refused queries behind a login form.
if (inBrowser() && !(await signedIn())) {
  createApp({
    render: () =>
      h(LoginView, {
        onSignedIn: () => {
          window.location.reload();
        },
      }),
  }).mount("#app");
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
