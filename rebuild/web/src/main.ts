import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp } from "vue";

import App from "./app/App.vue";
import { bridgeNotices } from "./app/notices";
import { createQueryClient } from "./app/queries";
import "./shared/ui/tokens.css";

const queryClient = createQueryClient();
void bridgeNotices(queryClient);
createApp(App).use(VueQueryPlugin, { queryClient }).mount("#app");
