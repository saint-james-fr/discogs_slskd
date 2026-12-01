/**
 * Row density (row 4.5): comfortable or compact, remembered across visits.
 *
 * A display preference, so it lives in `localStorage` rather than the store: it is about this window's eye, not about
 * the library, and a setting change would cost a write and a notice for something nobody else needs to see. The same
 * reasoning as the manual search mode.
 *
 * `readDensity` is written to tolerate storage being unavailable (private mode), because a preference that cannot be
 * saved should still render the list.
 */
export type Density = "comfortable" | "compact";

const KEY = "darksoulseek.list_density";

const isDensity = (value: unknown): value is Density => value === "comfortable" || value === "compact";

/** The remembered density, comfortable when nothing usable is stored. */
export const readDensity = (storage: Pick<Storage, "getItem"> | undefined): Density => {
  try {
    const stored = storage?.getItem(KEY);
    return isDensity(stored) ? stored : "comfortable";
  } catch {
    return "comfortable";
  }
};

/** Remembers the density. Storage failing is not worth failing a page over. */
export const storeDensity = (storage: Pick<Storage, "setItem"> | undefined, density: Density) => {
  try {
    storage?.setItem(KEY, density);
  } catch {
    // A density that cannot be saved is one that lasts until the window closes.
  }
};
