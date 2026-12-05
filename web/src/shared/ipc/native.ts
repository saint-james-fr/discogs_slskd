import { open, save } from "@tauri-apps/plugin-dialog";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";

import { inShell } from "./transport";

/** A shell-only action, in a browser: the page shows this sentence instead of an unhandled rejection. */
class NoShell extends Error {
  constructor(what: string) {
    super(`${what} needs the desktop app. In a browser, type the path instead.`);
    this.name = "NoShell";
  }
}

/** The system folder picker. `undefined` when the user cancels. */
export const pickFolder = async (title: string): Promise<string | undefined> => {
  if (!inShell()) {
    throw new NoShell("Choosing a folder");
  }
  const picked = await open({ directory: true, multiple: false, title });
  return picked ?? undefined;
};

/** The system save panel. `undefined` when the user cancels. */
export const pickSavePath = async (title: string, defaultPath: string): Promise<string | undefined> => {
  if (!inShell()) {
    throw new NoShell("Choosing where to save");
  }
  const picked = await save({ title, defaultPath });
  return picked ?? undefined;
};

/** Opens a page in the user's browser: the shell's opener, or a new tab when this is already a browser. */
export const openInBrowser = async (url: string): Promise<void> => {
  if (!inShell()) {
    window.open(url, "_blank", "noopener");
    return;
  }
  await openUrl(url);
};

/** Reveals a folder in the file manager. */
export const revealInFileManager = async (path: string): Promise<void> => {
  if (!inShell()) {
    throw new NoShell("Opening a folder");
  }
  await openPath(path);
};

/**
 * Offers a file download in the browser. Desktop callers should use `pickSavePath` + a write command instead.
 */
export const downloadTextFile = (filename: string, text: string, mime: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
};
