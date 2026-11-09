// Each view has its own URL, so refresh, back and forward land on the same page. Kept free of Vue so it can be tested alone.

export type AppView = "collection" | "waiting" | "downloads" | "failed" | "manual" | "monitor" | "settings";

export const VIEW_TITLES: Record<AppView, string> = {
  collection: "Collection",
  waiting: "Waiting for download",
  downloads: "Downloads",
  failed: "Failed",
  manual: "Manual search",
  monitor: "Monitor",
  settings: "Settings",
};

// The collection lives at the root, which is also where every unknown path lands.
const VIEW_PATHS: Record<AppView, string> = {
  collection: "/",
  waiting: "/waiting",
  downloads: "/downloads",
  failed: "/failed",
  manual: "/manual",
  monitor: "/monitor",
  settings: "/settings",
};

const SETUP_PATH = "/setup";

const VIEW_BY_PATH = new Map(Object.entries(VIEW_PATHS).map(([view, path]) => [path, view as AppView]));

const normalize = (pathname: string): string =>
  pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

export const pathOf = (view: AppView): string => VIEW_PATHS[view];

export const setupPath = (): string => SETUP_PATH;

export const isSetupPath = (pathname: string): boolean => normalize(pathname) === SETUP_PATH;

// Null when the path is not a known view, so the caller can send the browser back to the root.
// The setup page has its own path and is checked before this, since it is not a view.
export const parseRoute = (pathname: string): AppView | null => VIEW_BY_PATH.get(normalize(pathname)) ?? null;
