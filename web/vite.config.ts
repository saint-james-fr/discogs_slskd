import { fileURLToPath, URL } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

/** The daemon a dev server proxies to, so the browser build talks to it on one origin. */
const daemon = process.env.DSS_DAEMON_URL ?? "http://127.0.0.1:6767";

/** Everything the daemon answers itself: the SPA is Vite's, these are not. */
const daemonPaths = ["/api", "/login", "/register", "/auth/status", "/events", "/healthz"];

export default defineConfig({
  plugins: [tailwindcss(), vue()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 5273,
    strictPort: true,
    // Same-origin for the browser: the cookie the daemon sets is for 127.0.0.1, and the Origin/Host check passes.
    proxy: Object.fromEntries(daemonPaths.map((path) => [path, { target: daemon }])),
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts"],
    setupFiles: ["src/test-setup.ts"],
  },
});
