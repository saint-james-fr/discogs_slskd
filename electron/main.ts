import { join } from "node:path";
import { existsSync } from "node:fs";

import { app, BrowserWindow, ipcMain, Menu, nativeTheme, shell, type Tray } from "electron";

import { dockerAvailable, ensureDockerOnPath, stackIsRunning, startStack } from "./docker.ts";
import { appPort, dataDir, envFile } from "./paths.ts";
import { isServerRunning, pollHealth, restartServer, startServer, stopServer } from "./server.ts";
import { readPackagedBuildInfo } from "./build-info.ts";
import { createTray, showWindow, updateTrayTooltip, writeInstallMeta } from "./tray.ts";

// One instance. A second launch is almost always a stray double-click while the window is hidden, and a
// second server on the same port and database would fight the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

const serverUrl = `http://127.0.0.1:${appPort}`;
let win: BrowserWindow | null = null;
let splash: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let windowReady = false;
let splashShownAt = 0;
let splashStatusPending: string | null = null;
let splashDomReady = false;

const SPLASH_MIN_MS = 400;

const windowBackground = (): string => (nativeTheme.shouldUseDarkColors ? "#1c1c1e" : "#f5f5f7");

const openWindow = (): void => {
  if (!windowReady) {
    if (splash !== null && !splash.isDestroyed()) splash.show();
    return;
  }
  if (win === null) return;
  showWindow(win);
};

const closeSplash = (): void => {
  const current = splash;
  splash = null;
  if (current !== null && !current.isDestroyed()) current.close();
};

const closeSplashWhenReady = async (): Promise<void> => {
  const shownAt = splashShownAt;
  if (shownAt > 0) {
    const wait = SPLASH_MIN_MS - (Date.now() - shownAt);
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
  }
  closeSplash();
};

const paintSplashStatus = (text: string): void => {
  if (splash === null || splash.isDestroyed()) return;
  void splash.webContents
    .executeJavaScript(`document.getElementById("status").textContent = ${JSON.stringify(text)}`)
    .catch(() => undefined);
};

const setSplashStatus = (text: string): void => {
  splashStatusPending = text;
  if (splashDomReady) paintSplashStatus(text);
};

const createSplash = (): void => {
  splash = new BrowserWindow({
    width: 400,
    height: 460,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    center: true,
    show: false,
    backgroundColor: windowBackground(),
    title: "darksoulseek",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  splash.on("closed", () => {
    splash = null;
  });
  const paintSplashVersion = (): void => {
    if (splash === null || splash.isDestroyed()) return;
    const { commitSha } = readPackagedBuildInfo();
    const label = `${app.getVersion()} · ${commitSha}`;
    void splash.webContents
      .executeJavaScript(`document.getElementById("version").textContent = ${JSON.stringify(label)}`)
      .catch(() => undefined);
  };
  splash.webContents.once("did-finish-load", () => {
    paintSplashVersion();
    splashDomReady = true;
    if (splashStatusPending !== null) paintSplashStatus(splashStatusPending);
  });
  splash.once("ready-to-show", () => {
    if (splash !== null && !splash.isDestroyed() && !windowReady) {
      splashShownAt = Date.now();
      splash.show();
    }
  });
  void splash.loadFile(join(app.getAppPath(), "dist", "electron", "splash.html"));
};

const createWindow = (): void => {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: "darksoulseek",
    backgroundColor: windowBackground(),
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
  setSplashStatus("Starting…");

  // Finder gives this process launchd's PATH, which has no Docker in it. Add it before any check, and pass the
  // result down: the server child inherits process.env, so its own `docker` calls get the same fix.
  ensureDockerOnPath();

  if (!isServerRunning()) {
    setSplashStatus("Starting server…");
    startServer();
  }

  const healthUrl = `${serverUrl}/api/health`;
  const dockerTask = (async (): Promise<boolean> => {
    setSplashStatus("Checking Docker…");
    const available = await dockerAvailable();
    if (!available) return false;
    if (!existsSync(envFile())) return true;
    if (await stackIsRunning()) return true;
    setSplashStatus("Starting Soulseek and Redis…");
    return (await startStack()).ok;
  })();

  let healthy = false;
  let dockerOk = false;
  [dockerOk, healthy] = await Promise.all([dockerTask, pollHealth(healthUrl, 45_000, setSplashStatus)]);
  // A stale pid can be alive while startup is still wedged or never bound the port; restart once.
  if (!healthy) {
    setSplashStatus("Restarting server…");
    healthy = await restartServer(healthUrl, 60_000, setSplashStatus);
  }
  const window = win;
  let opened = false;
  if (healthy && window !== null) {
    try {
      setSplashStatus("Loading…");
      const painted = new Promise<void>((resolve) => {
        window.once("ready-to-show", () => resolve());
      });
      await window.loadURL(serverUrl);
      await painted;
      windowReady = true;
      showWindow(window);
      await closeSplashWhenReady();
      opened = true;
    } catch {
      setSplashStatus("Couldn't start");
    }
  } else {
    setSplashStatus(dockerOk ? "Couldn't start" : "Docker isn't running");
  }

  if (tray !== null) updateTrayTooltip(tray, opened ? "ready" : "starting-failed");
  if (opened) writeInstallMeta();
};

app.whenReady().then(() => {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]),
  );
  tray = createTray({ open: openWindow, quit: () => app.quit() });
  createSplash();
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
  closeSplash();
  // The API child goes; the containers stay up so Soulseek keeps working after the app is quit.
  stopServer();
  tray?.destroy();
  tray = null;
});

void dataDir;
