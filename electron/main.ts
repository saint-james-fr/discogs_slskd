import { join } from "node:path";
import { existsSync } from "node:fs";

import { app, BrowserWindow, ipcMain, Menu, shell, type Tray } from "electron";

import { dockerAvailable, ensureDockerOnPath, startStack } from "./docker.ts";
import { appPort, dataDir, envFile } from "./paths.ts";
import { isServerRunning, restartServer, startServer, stopServer, waitForHealth } from "./server.ts";
import { createTray, showWindow, updateTrayTooltip, writeInstallMeta } from "./tray.ts";

// One instance. A second launch is almost always a stray double-click while the window is hidden, and a
// second server on the same port and database would fight the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

const serverUrl = `http://127.0.0.1:${appPort}`;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

const openWindow = (): void => {
  if (win === null) return;
  showWindow(win);
};

const createWindow = (): void => {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: "darksoulseek",
    backgroundColor: "#111111",
    webPreferences: {
      preload: join(app.getAppPath(), "dist", "electron", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Closing the window hides it: the server keeps running, so searches and downloads continue.
  win.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    win?.hide();
  });
  // External links open in the browser, never inside the app shell.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
};

const boot = async (): Promise<void> => {
  if (tray !== null) updateTrayTooltip(tray, "starting");

  // Finder gives this process launchd's PATH, which has no Docker in it. Add it before any check, and pass the
  // result down: the server child inherits process.env, so its own `docker` calls get the same fix.
  ensureDockerOnPath();

  // Before the wizard has run there is no .env, and compose cannot start a stack from nothing. The wizard
  // starts the containers itself once it has written one.
  let dockerOk = await dockerAvailable();
  if (dockerOk && existsSync(envFile())) {
    const up = await startStack();
    dockerOk = up.ok;
  }

  if (!isServerRunning()) startServer();
  const healthy = await waitForHealth(`${serverUrl}/api/health`, 30_000);
  if (healthy && win !== null) await win.loadURL(serverUrl);

  if (tray !== null) updateTrayTooltip(tray, healthy ? "ready" : "starting-failed");
  if (healthy) writeInstallMeta();
};

app.whenReady().then(() => {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]),
  );
  tray = createTray({ open: openWindow, quit: () => app.quit() });
  createWindow();
  void boot();
});

// The one request the wizard needs from the shell: the server reads .env at boot, so setup can only take
// effect after the child process is replaced. The window reloads itself once the API is answering again.
// One restart at a time: two concurrent calls would stop the server the other just started.
let isRestarting = false;
ipcMain.handle("darksoulseek:restart-server", async () => {
  if (isRestarting) return false;
  isRestarting = true;
  if (tray !== null) updateTrayTooltip(tray, "starting");
  try {
    const healthy = await restartServer(`${serverUrl}/api/health`);
    if (tray !== null) updateTrayTooltip(tray, healthy ? "ready" : "starting-failed");
    return healthy;
  } finally {
    isRestarting = false;
  }
});

// macOS convention: the app stays alive with no window. Quitting is explicit, from the menu bar or Cmd+Q.
app.on("window-all-closed", () => {});

app.on("second-instance", openWindow);

app.on("activate", () => {
  if (win === null) createWindow();
  openWindow();
});

app.on("before-quit", () => {
  isQuitting = true;
  // The API child goes; the containers stay up so Soulseek keeps working after the app is quit.
  stopServer();
  tray?.destroy();
  tray = null;
});

void dataDir;
