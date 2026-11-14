import { contextBridge, ipcRenderer } from "electron";

// The renderer is the same web app a browser loads and talks to the API over localhost, so this bridge stays
// tiny: the one thing the web cannot do is restart the server process it is served by.
contextBridge.exposeInMainWorld("darksoulseek", {
  platform: process.platform,
  // Resolves true once the API answers again, false if it did not come back. Never throws: the wizard shows
  // the result and the user can restart from the menu bar instead.
  restartServer: (): Promise<boolean> => ipcRenderer.invoke("darksoulseek:restart-server") as Promise<boolean>,
  // Quits and starts a fresh process (menu-bar Quit + reopen). Use after .env / Soulseek sign-in changes.
  relaunchApp: (): Promise<void> => ipcRenderer.invoke("darksoulseek:relaunch-app") as Promise<void>,
});
