import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { app, BrowserWindow, ipcMain, Menu, nativeTheme, shell, type Tray } from "electron";

import { appPort, dataDir, envFile, resourcesDir } from "./paths.ts";
import { isServerRunning, pollHealth, restartServer, startServer, stopServer } from "./server.ts";
import {
  isSlskdRunning,
  readSoulseekLink,
  slskdRuntime,
  startSlskd,
  stopSlskd,
  stopSlskdListener,
  type SlskdRuntime,
} from "./slskd.ts";
import { RUNTIME_MARKER, type MigrationDeps } from "./slskd-migration.ts";
import { runInstallMigrations } from "../src/migrations/runner.ts";
import { slskdEnvFromConfig, type SlskdEnvInput } from "../src/slskd/env.ts";
import { loadConfig } from "../src/config.ts";
import { trimLogFileIfNeeded } from "../src/log-trim.ts";
import { readPackagedBuildInfo } from "./build-info.ts";
import { createTray, readInstallMeta, showWindow, updateTrayTooltip, writeInstallMeta, type TrayHandle } from "./tray.ts";

// One instance. A second launch is almost always a stray double-click while the window is hidden, and a
// second server on the same port and database would fight the first.
// `exit`, not `quit`: `quit` is a request the event loop services later, so the module keeps running and
// registers its handlers. The second process then receives the `activate` macOS sends any Dock or Finder
// launch, runs it against an app that is not ready, and dies on "Cannot create BrowserWindow before app is
// ready". `exit` ends the process here, before any handler exists.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}

const serverUrl = `http://127.0.0.1:${appPort}`;
let win: BrowserWindow | null = null;
let splash: BrowserWindow | null = null;
let tray: Tray | null = null;
// The same tray plus the setter that flips its Start/Stop engine entry.
let trayHandle: TrayHandle | null = null;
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
    // Windows and Linux draw the taskbar and title-bar icon from here; on macOS the bundle's icon is used.
    ...(process.platform === "darwin"
      ? {}
      : { icon: join(resourcesDir(), "darksoulseek", "darksoulseek.png") }),
    webPreferences: {
      preload: join(app.getAppPath(), "dist", "electron", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Fill the work area on launch: as big as the screen allows, never past it, and the user can still un-maximize.
  win.maximize();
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

  const slskd = slskdRuntime(resourcesDir(), dataDir());
  const slskdTask = (async (): Promise<"ok" | "failed" | "not_configured"> => {
    if (!existsSync(envFile())) return "not_configured";
    setSplashStatus("Checking Soulseek…");
    const previousVersion = readInstallMeta()?.appVersion ?? null;
    const migration = await runSlskdMigration(previousVersion);
    if (migration === "failed") return "failed";
    // Already running from a previous session: reattach rather than restart the engine under active transfers.
    if (await isSlskdRunning(slskd)) return "ok";
    setSplashStatus("Starting Soulseek…");
    return startSlskdWithConfig(slskd);
  })();

  if (!isServerRunning()) {
    setSplashStatus("Starting server…");
    startServer();
  }

  const healthUrl = `${serverUrl}/api/health`;
  let healthy = false;
  let slskdState: "ok" | "failed" | "not_configured" = "not_configured";
  [slskdState, healthy] = await Promise.all([slskdTask, pollHealth(healthUrl, 45_000, setSplashStatus)]);
  // From here on, a dead engine gets restarted instead of waiting for the user to notice.
  startSlskdWatchdog(slskd, () => {
    if (tray !== null) updateTrayTooltip(tray, "ready");
    trayHandle?.setEngineRunning(true);
  });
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
    setSplashStatus(slskdState === "failed" ? "Soulseek couldn't start" : "Couldn't start");
  }

  if (tray !== null) updateTrayTooltip(tray, opened ? "ready" : "starting-failed");
  if (opened) writeInstallMeta();
};

// The marker is a file beside .env, so a rollback to Docker is one line in .env plus this file's absence.
const runSlskdMigration = async (previousVersion: string | null): Promise<"ok" | "failed"> => {
  const envText = existsSync(envFile()) ? readFileSync(envFile(), "utf8") : "";
  const isConfigured = /^SLSKD_API_KEY=.+$/m.test(envText);
  const markerPath = join(dataDir(), RUNTIME_MARKER);
  const slskdRuntimeDeps: MigrationDeps = {
    dataDir: dataDir(),
    isConfigured,
    composeDir: resourcesDir(),
    envFile: envFile(),
    readMarker: () => (existsSync(markerPath) ? readFileSync(markerPath, "utf8").trim() : null),
    writeMarker: (value) => writeFileSync(markerPath, value, "utf8"),
  };
  const outcome = await runInstallMigrations({
    phase: "electron",
    dataDir: dataDir(),
    currentVersion: app.getVersion(),
    previousVersion,
    slskdRuntimeDeps,
  });
  if (!outcome.ok) {
    if (outcome.blocking) setSplashStatus("Soulseek is still running in Docker");
    return "failed";
  }
  if (outcome.ran.includes("docker-slskd-off")) {
    await new Promise<void>((resolve) => setTimeout(resolve, 2_000));
  }
  return "ok";
};

const startSlskdWithConfig = async (runtime: SlskdRuntime): Promise<"ok" | "failed"> => {
  try {
    // loadConfig reads .env through process.env, which the server child also does; here it is the source of the
    // folder paths and the API key the child needs.
    if (existsSync(envFile())) process.loadEnvFile(envFile());
    const config = loadConfig(process.env);
    const env: SlskdEnvInput = slskdEnvFromConfig(config);
    const result = await startSlskd(runtime, env);
    if (result.kind === "running") return "ok";
    if (result.kind === "refused_folders") {
      setSplashStatus("Soulseek cannot write to its folders");
      console.error(`slskd refused its folders:\n${result.folders.join("\n")}`);
      return "failed";
    }
    console.error(`slskd did not start: ${result.message}`);
    return "failed";
  } catch (error) {
    console.error("slskd failed to start", error);
    return "failed";
  }
};

// Keeps the engine alive after boot.
//
// slskd used to be started once and never checked again, so when it died of an out-of-memory crash at 03:46 the
// machine sat idle until the user noticed hours later. Nothing in the app touched slskd's process after `boot()`.
// The watchdog asks the engine's own HTTP port, so it also catches a process that is alive but wedged.
const WATCHDOG_INTERVAL_MS = 30_000;
// HTTP can answer while Soulseek is wedged (e.g. Disconnecting). Three ticks before a full engine restart.
const SOULSEEK_DOWN_TICKS = 3;
// isLoggingIn can stay true indefinitely while HTTP keeps answering; without a cap the watchdog never restarts.
const SOULSEEK_CONNECTING_MAX_TICKS = 40;
// A crash loop must not spin: each failed restart waits longer, up to a minute, and a success resets it.
const RESTART_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000];
let watchdog: NodeJS.Timeout | null = null;
let watchdogFailures = 0;
let watchdogBusy = false;
let soulseekDownTicks = 0;
let soulseekConnectingTicks = 0;

// Set when the user stops the engine from the menu bar. The watchdog respects it, so a deliberate stop stays stopped.
let engineStoppedByUser = false;

const slskdApiKey = (): string | null => {
  if (!existsSync(envFile())) return null;
  process.loadEnvFile(envFile());
  const key = process.env.SLSKD_API_KEY?.trim() ?? "";
  return key === "" ? null : key;
};

const trySlskdSoftReconnect = async (runtime: SlskdRuntime, apiKey: string): Promise<boolean> => {
  try {
    const response = await fetch(`${runtime.baseUrl}/api/v0/server`, {
      method: "PUT",
      headers: { "X-API-Key": apiKey },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, 8_000));
    const link = await readSoulseekLink(runtime.baseUrl, apiKey);
    return link.loggedIn;
  } catch {
    return false;
  }
};

const restartSlskdEngine = async (runtime: SlskdRuntime, reason: string): Promise<void> => {
  watchdogFailures += 1;
  const wait = RESTART_BACKOFF_MS[Math.min(watchdogFailures - 1, RESTART_BACKOFF_MS.length - 1)];
  console.error(`${reason}; restarting in ${wait} ms (attempt ${watchdogFailures}).`);
  await stopSlskdListener(runtime);
  await new Promise<void>((resolve) => setTimeout(resolve, wait));
  await startSlskdWithConfig(runtime);
};

const startSlskdWatchdog = (runtime: SlskdRuntime, onRecovered?: () => void): void => {
  if (watchdog !== null) return;
  const tick = async (): Promise<void> => {
    if (watchdogBusy || engineStoppedByUser) return;
    watchdogBusy = true;
    try {
      const apiKey = slskdApiKey();
      if (apiKey === null) return;

      if (await isSlskdRunning(runtime)) {
        trimLogFileIfNeeded(runtime.logFile);
        const link = await readSoulseekLink(runtime.baseUrl, apiKey);
        if (link.loggedIn) {
          soulseekDownTicks = 0;
          soulseekConnectingTicks = 0;
          if (watchdogFailures > 0) onRecovered?.();
          watchdogFailures = 0;
          return;
        }
        if (link.reachable && link.connecting) {
          soulseekConnectingTicks += 1;
          if (soulseekConnectingTicks < SOULSEEK_CONNECTING_MAX_TICKS) return;
          soulseekConnectingTicks = 0;
        } else {
          soulseekConnectingTicks = 0;
        }
        soulseekDownTicks += 1;
        if (soulseekDownTicks < SOULSEEK_DOWN_TICKS) return;
        soulseekDownTicks = 0;
        if (await trySlskdSoftReconnect(runtime, apiKey)) {
          if (watchdogFailures > 0) onRecovered?.();
          watchdogFailures = 0;
          return;
        }
        await restartSlskdEngine(
          runtime,
          `slskd answers HTTP but Soulseek is not logged in (state: ${link.state})`,
        );
        return;
      }

      soulseekDownTicks = 0;
      await restartSlskdEngine(runtime, "slskd is not running");
    } finally {
      watchdogBusy = false;
    }
  };
  watchdog = setInterval(() => void tick(), WATCHDOG_INTERVAL_MS);
};

app.whenReady().then(() => {
  // The macOS role-based menu (appMenu/editMenu/…) has no Windows equivalent: Windows resolves it into entries
  // with no labels. A Windows build gets no menu bar at all, which is what the tray-only shell wants there.
  if (process.platform === "darwin") {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]),
    );
  } else {
    Menu.setApplicationMenu(null);
  }
  trayHandle = createTray({
    open: openWindow,
    quit: () => app.quit(),
    stopEngine: () => {
      const runtime = slskdRuntime(resourcesDir(), dataDir());
      engineStoppedByUser = true;
      void stopSlskd(runtime).then(() => {
        if (tray !== null) updateTrayTooltip(tray, "engine-stopped");
        trayHandle?.setEngineRunning(false);
      });
    },
    startEngine: () => {
      const runtime = slskdRuntime(resourcesDir(), dataDir());
      engineStoppedByUser = false;
      if (tray !== null) updateTrayTooltip(tray, "starting");
      void startSlskdWithConfig(runtime).then((state) => {
        const running = state === "ok";
        trayHandle?.setEngineRunning(running);
        if (running) engineStoppedByUser = false;
        if (tray !== null) updateTrayTooltip(tray, running ? "ready" : "starting-failed");
      });
    },
  });
  tray = trayHandle.tray;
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

ipcMain.handle("darksoulseek:relaunch-app", () => {
  app.relaunch();
  app.quit();
});

// macOS convention: the app stays alive with no window. Quitting is explicit, from the menu bar or Cmd+Q.
app.on("window-all-closed", () => {});

app.on("second-instance", openWindow);

// `activate` can arrive before `ready` -- macOS delivers it on the Dock click that launched the app. A
// BrowserWindow cannot be built yet, so the creation waits for `whenReady` rather than throwing the shell.
app.on("activate", () => {
  if (!app.isReady()) {
    app.whenReady().then(openWindow);
    return;
  }
  if (win === null) createWindow();
  openWindow();
});

app.on("before-quit", () => {
  isQuitting = true;
  closeSplash();
  // Only the API child goes. slskd is detached on purpose and keeps downloading after the app quits, which is
  // what the container used to do; the tray's "Stop Soulseek engine" is the way to end it.
  stopServer();
  tray?.destroy();
  tray = null;
});

void dataDir;
