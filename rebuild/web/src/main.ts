import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp } from "vue";

import App from "./app/App.vue";
import { bridgeNotices } from "./app/notices";
import { createQueryClient } from "./app/queries";
import "./shared/ui/tokens.css";
import "./shared/ui/base.css";

const queryClient = createQueryClient();
// Listening before the first query runs, so no change between that fetch and the listener goes unseen.
await bridgeNotices(queryClient);
createApp(App).use(VueQueryPlugin, { queryClient }).mount("#app");
