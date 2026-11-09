import { createApp } from "vue";

import App from "./App.vue";
import "./tokens.css";
import "./shell.css";
import "./release-row.css";
import "./library.css";
import "./styles.css";
import "./settings.css";
import "./drag-drop.css";
import "./macos-native.css";
import "./responsive.css";

const shell = (window as Window & { darksoulseek?: { platform?: string } }).darksoulseek;
if (shell?.platform !== undefined) {
  document.documentElement.dataset.shell = "electron";
  document.documentElement.dataset.platform = shell.platform;
}

createApp(App).mount("#app");
