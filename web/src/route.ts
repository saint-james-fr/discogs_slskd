// Each view has its own URL, so refresh, back and forward land on the same page. Kept free of Vue so it can be tested alone.

export type AppView = "library" | "hunt" | "needs-you" | "handling" | "search" | "settings";

export type HuntStage = "queue" | "transfers";

export const VIEW_TITLES: Record<AppView, string> = {
  library: "Library",
  hunt: "Hunt",
  "needs-you": "Needs you",
  handling: "Handling",
  search: "Manual search",
  settings: "Settings",
};

const VIEW_PATHS: Record<AppView, string> = {
  library: "/",
  hunt: "/hunt",
  "needs-you": "/needs-you",
  handling: "/handling",
  search: "/search",
  settings: "/settings",
};

const SETUP_PATH = "/setup";

// Old bookmarks from v1 still land on the right screen.
const LEGACY_PATHS: Record<string, AppView> = {
  "/collection": "library",
  "/waiting": "hunt",
  "/downloads": "hunt",
  "/failed": "needs-you",
  "/manual": "search",
  "/monitor": "settings",
};

const VIEW_BY_PATH = new Map(Object.entries(VIEW_PATHS).map(([view, path]) => [path, view as AppView]));

const normalize = (pathname: string): string =>
  pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

export const pathOf = (view: AppView): string => VIEW_PATHS[view];

export const setupPath = (): string => SETUP_PATH;

export const isSetupPath = (pathname: string): boolean => normalize(pathname) === SETUP_PATH;

// Which Hunt tab an old URL implied. Canonical /hunt uses ?stage= when needed.
export const huntStageForPath = (pathname: string): HuntStage => {
  const path = normalize(pathname);
  if (path === "/downloads") return "transfers";
  return "queue";
};

// Null when the path is not a known view, so the caller can send the browser back to the root.
export const parseRoute = (pathname: string): AppView | null => {
  const path = normalize(pathname);
  if (parseReleaseId(path) !== null) return null;
  const legacy = LEGACY_PATHS[path];
  if (legacy !== undefined) return legacy;
  return VIEW_BY_PATH.get(path) ?? null;
};

export const parseReleaseId = (pathname: string): number | null => {
  const path = normalize(pathname);
  const match = /^\/release\/(\d+)$/.exec(path);
  if (match === null) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) ? id : null;
};

export const releasePath = (releaseId: number): string => `/release/${releaseId}`;
