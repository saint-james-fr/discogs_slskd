import { inBrowser } from "./auth";

/**
 * The installable app shell. Registration is deliberately skipped where it cannot work or would lie: the Tauri
 * window, the Vite dev server, and a plain-HTTP LAN origin (`http://<name>.local`). A service worker needs a
 * secure context, so the installable path is the tailnet's HTTPS URL (or localhost).
 */
export const registerPwa = (): void => {
  if (!inBrowser() || !import.meta.env.PROD) {
    return;
  }
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    return;
  }
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // A failed registration is not a page failure: the app runs online exactly as before.
    });
  });
};
