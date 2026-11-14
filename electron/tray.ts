import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { app, Menu, nativeImage, Tray, type BrowserWindow } from "electron";

import { dataDir, installMetaFile, trayIcon } from "./paths.ts";

// The macOS menu bar icon. It is the only thing that says "still running" once the window is closed, so it
// exists from the moment the app is ready, before the engine or the server have answered.

type Meta = { appVersion: string; lastLaunchedAt: string };

export const readInstallMeta = (): Meta | null => {
  try {
    return JSON.parse(readFileSync(installMetaFile(), "utf8")) as Meta;
  } catch {
    return null;
  }
};

export const writeInstallMeta = (): void => {
  mkdirSync(dataDir(), { recursive: true });
  const meta: Meta = { appVersion: app.getVersion(), lastLaunchedAt: new Date().toISOString() };
  writeFileSync(installMetaFile(), JSON.stringify(meta, null, 2), "utf8");
};

export type TrayActions = {
  open: () => void;
  quit: () => void;
  // Stops the Soulseek engine while leaving the app running. Quitting the app does not stop it, so there has to be
  // an explicit way to.
  stopEngine: () => void;
  // The counterpart to stopEngine. It also clears the "stopped on purpose" flag the watchdog respects.
  startEngine: () => void;
};

export type TrayHandle = {
  tray: Tray;
  // Reflects a deliberate start/stop in the menu, so "Stop" and "Start" are never both offered.
  setEngineRunning: (running: boolean) => void;
};

export const createTray = (actions: TrayActions): TrayHandle => {
  const image = nativeImage.createFromPath(trayIcon());
  // Template images are tinted by macOS for the light and dark menu bar, and by invert-on-click. On Windows a
  // template image would render as a flat black silhouette, so the untinted artwork is the correct default there.
  if (process.platform === "darwin") image.setTemplateImage(true);
  const tray = new Tray(image);
  tray.setToolTip("darksoulseek");
  // The engine entry flips between Stop and Start, so a deliberate stop is undone from where it was made.
  let engineRunning = true;
  const setEngineRunning = (running: boolean): void => {
    engineRunning = running;
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open darksoulseek", click: actions.open },
        { type: "separator" },
        engineRunning
          ? { label: "Stop Soulseek engine", click: actions.stopEngine }
          : { label: "Start Soulseek engine", click: actions.startEngine },
        { label: "Quit darksoulseek", click: actions.quit },
      ]),
    );
  };
  setEngineRunning(true);
  // Clicking the icon is the fastest way back to the window when it is hidden. On Windows a left click is what
  // opens the window, and the context menu belongs to right click, which Electron already wires up.
  tray.on("click", actions.open);
  return { tray, setEngineRunning };
};

export const updateTrayTooltip = (
  tray: Tray,
  state: "starting" | "ready" | "setup" | "starting-failed" | "engine-stopped",
): void => {
  const labels: Record<typeof state, string> = {
    starting: "darksoulseek — starting",
    ready: "darksoulseek — running",
    setup: "darksoulseek — setup needed",
    "starting-failed": "darksoulseek — could not start",
    "engine-stopped": "darksoulseek — Soulseek engine stopped",
  };
  tray.setToolTip(labels[state]);
};

export const showWindow = (win: BrowserWindow): void => {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
};
