/**
 * Manual search mode (13.2): release mode searches the whole release, track mode names one track. Track mode is the
 * deliberate choice, so it is the one worth remembering across visits; the remembered value is read once at start and
 * written on every change.
 */
export type SearchMode = "release" | "track";

const MODE_KEY = "darksoulseek.manual_search_mode";

const isSearchMode = (value: unknown): value is SearchMode => value === "release" || value === "track";

/** The remembered mode, `release` when nothing usable is stored. */
export const readStoredMode = (storage: Pick<Storage, "getItem"> | undefined): SearchMode => {
  const stored = storage?.getItem(MODE_KEY);
  return isSearchMode(stored) ? stored : "release";
};

/** Remembers the mode. Storage can be unavailable (private mode), which is not worth failing a search over. */
export const storeMode = (storage: Pick<Storage, "setItem"> | undefined, mode: SearchMode) => {
  try {
    storage?.setItem(MODE_KEY, mode);
  } catch {
    // A mode that cannot be saved is only a mode remembered until the window closes.
  }
};

/** The words to send: what was typed, trimmed, with the track named when the user is in track mode. */
export const searchWords = (typed: string, mode: SearchMode, track: string) => {
  const words = typed.trim();
  if (mode === "release") {
    return words;
  }
  const trackWords = track.trim();
  return trackWords === "" ? words : `${words} ${trackWords}`;
};

/** Whether a search can start: something typed, and in track mode something to look for. */
export const canSearch = (typed: string, mode: SearchMode, track: string) =>
  searchWords(typed, mode, track).length > 0;
