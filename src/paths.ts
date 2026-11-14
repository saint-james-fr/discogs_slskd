import { homedir } from "node:os";
import { join, resolve } from "node:path";

// Where the app keeps everything it writes. A packaged build sets DARKSOULSEEK_DATA to
// ~/Library/Application Support/darksoulseek (see defaultDataDir), so nothing is written inside the .app
// bundle, which is replaced on every update. A contributor running `yarn dev` leaves it unset and gets the
// repo root, which is what every path assumed before packaging existed.

export const dataDir = (env: NodeJS.ProcessEnv = process.env): string => {
  const configured = env["DARKSOULSEEK_DATA"]?.trim() ?? "";
  return configured === "" ? process.cwd() : resolve(configured);
};

// Home for a fresh install, before anything exists. Per-platform: ~/Library/Application Support on macOS,
// %APPDATA% on Windows. The Electron shell hands the server its own app.getPath("userData") instead, so this
// only matters to the non-Electron entry point (yarn start, scripts, tests).
export const defaultDataDir = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string => {
  if (platform === "win32") {
    const appData = env["APPDATA"]?.trim() ?? "";
    return join(appData === "" ? homedir() : appData, "darksoulseek");
  }
  return join(homedir(), "Library", "Application Support", "darksoulseek");
};

// Where docker-compose.yml, the built web UI and the server bundle live. A packaged build points at the
// Electron resources directory; in dev it is the repo root.
export const resourcesDir = (env: NodeJS.ProcessEnv = process.env): string => {
  const configured = env["DARKSOULSEEK_RESOURCES"]?.trim() ?? "";
  return configured === "" ? process.cwd() : resolve(configured);
};

export const envFilePath = (env: NodeJS.ProcessEnv = process.env): string => join(dataDir(env), ".env");
