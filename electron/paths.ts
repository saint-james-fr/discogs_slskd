import { app } from "electron";
import { join } from "node:path";

// Paths inside the bundle. Everything the app writes lives under dataDir; everything here is read-only and
// replaced on every update.

export const resourcesDir = (): string => process.resourcesPath;

export const dataDir = (): string => app.getPath("userData");

export const serverEntry = (): string => join(resourcesDir(), "server", "server.js");

export const webDir = (): string => join(resourcesDir(), "web");

export const composeDir = (): string => resourcesDir();

export const envFile = (): string => join(dataDir(), ".env");

export const installMetaFile = (): string => join(dataDir(), ".install-meta.json");

export const serverPidFile = (): string => join(dataDir(), ".server.pid");

export const trayIcon = (): string => join(resourcesDir(), "darksoulseek", "darksoulseek-Template.png");

// A fixed stack name, so an update restarts the same containers instead of starting a second set beside them.
export const composeProject = "darksoulseek";

export const appPort = 3847;
