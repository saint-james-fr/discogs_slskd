import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp } from "vue";
import { createWebHashHistory } from "vue-router";

import App from "./app/App.vue";
import { bridgeNotices } from "./app/notices";
import { createQueryClient } from "./app/queries";
import { createAppRouter } from "./app/router";
import "./shared/ui/tokens.css";
import "./shared/ui/base.css";

const queryClient = createQueryClient();
// Hash history: the bundled app serves one file, so a reload on /#/release/12 still finds it.
const router = createAppRouter(queryClient, createWebHashHistory());
// Listening before the first query runs, so no change between that fetch and the listener goes unseen. The router is
// passed in because the menu asks for a page through this same notice stream.
await bridgeNotices(queryClient, router);
createApp(App).use(VueQueryPlugin, { queryClient }).use(router).mount("#app");
