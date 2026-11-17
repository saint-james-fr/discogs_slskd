import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

/** The system folder picker. `undefined` when the user cancels. */
export const pickFolder = async (title: string): Promise<string | undefined> => {
  const picked = await open({ directory: true, multiple: false, title });
  return picked ?? undefined;
};

/** Opens a Discogs release page in the default browser; the capability allows nothing else. */
export const openInBrowser = (url: string) => openUrl(url);
