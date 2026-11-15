// Each view has its own URL, so refresh, back and forward land on the same page. Kept free of Vue so it can be tested alone.

import { isInboxLaneName, type InboxLane } from "../../src/releases/inbox-lanes.ts";

export type AppView =
  | "library"
  | "wantlist"
  | "hunt"
  | "needs-you"
  | "handling"
  | "search"
  | "help"
  | "stats"
  | "settings"
  | "diagnostics";

export type HuntStage = "queue" | "transfers" | "auto";

export const VIEW_TITLES: Record<AppView, string> = {
  library: "Library",
  wantlist: "Wantlist",
  hunt: "Hunt",
  "needs-you": "Needs you",
  handling: "Handling",
  search: "Manual search",
  help: "Help",
  stats: "Statistics",
  settings: "Settings",
  diagnostics: "Diagnostics",
};

const VIEW_PATHS: Record<AppView, string> = {
  library: "/",
  wantlist: "/wantlist",
  hunt: "/hunt",
  "needs-you": "/needs-you",
  handling: "/handling",
  search: "/search",
  help: "/help",
  stats: "/stats",
  settings: "/settings",
  diagnostics: "/diagnostics",
};

const SETUP_PATH = "/setup";

// Old bookmarks from v1 still land on the right screen.
const LEGACY_PATHS: Record<string, AppView> = {
  "/collection": "library",
  "/waiting": "hunt",
  "/downloads": "hunt",
  "/failed": "needs-you",
  "/manual": "search",
  "/monitor": "diagnostics",
};

const VIEW_BY_PATH = new Map(Object.entries(VIEW_PATHS).map(([view, path]) => [path, view as AppView]));

const normalize = (pathname: string): string =>
  pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

export const pathOf = (view: AppView): string => VIEW_PATHS[view];

const NEEDS_YOU_LANE_PATH = /^\/needs-you\/([^/]+)$/;

export const pathOfNeedsYouLane = (lane: InboxLane): string => `/needs-you/${lane}`;

// Handling has its own sidebar destination; only the five inbox lanes live under /needs-you/.
export const parseNeedsYouLane = (pathname: string): InboxLane | null => {
  const path = normalize(pathname);
  const match = NEEDS_YOU_LANE_PATH.exec(path);
  if (match === null) return null;
  const slug = match[1]!;
  if (slug === "handling" || !isInboxLaneName(slug)) return null;
  return slug;
};

export const setupPath = (): string => SETUP_PATH;

export const isSetupPath = (pathname: string): boolean => normalize(pathname) === SETUP_PATH;

const HUNT_STAGE_PATH = /^\/hunt\/(queue|transfers|auto)$/;

export const pathOfHuntStage = (stage: HuntStage): string => {
  switch (stage) {
    case "transfers":
      return "/hunt/transfers";
    case "auto":
      return "/hunt/auto";
    default:
      return "/hunt/queue";
  }
};

export const parseHuntStage = (pathname: string): HuntStage | null => {
  const path = normalize(pathname);
  if (path === "/hunt/transfers") return "transfers";
  if (path === "/hunt/auto") return "auto";
  if (path === "/hunt" || path === "/hunt/queue") return "queue";
  const match = HUNT_STAGE_PATH.exec(path);
  if (match !== null) return match[1] as HuntStage;
  return null;
};

// Legacy URLs and bare /hunt before path-based stages are normalized in applyRoute.
export const huntStageForPath = (pathname: string): HuntStage => {
  const path = normalize(pathname);
  if (path === "/downloads") return "transfers";
  return parseHuntStage(pathname) ?? "queue";
};

export const HUNT_STAGE_LABELS: Record<HuntStage, string> = {
  queue: "Search queue",
  transfers: "Transfers",
  auto: "Auto",
};

// Null when the path is not a known view, so the caller can send the browser back to the root.
export const parseRoute = (pathname: string): AppView | null => {
  const path = normalize(pathname);
  if (parseReleaseId(path) !== null || parseReleaseCompareId(path) !== null) return null;
  const legacy = LEGACY_PATHS[path];
  if (legacy !== undefined) return legacy;
  if (path === VIEW_PATHS["needs-you"] || parseNeedsYouLane(pathname) !== null) return "needs-you";
  if (path === "/hunt" || parseHuntStage(pathname) !== null) return "hunt";
  return VIEW_BY_PATH.get(path) ?? null;
};

export const parseReleaseId = (pathname: string): number | null => {
  const path = normalize(pathname);
  const match = /^\/release\/(\d+)$/.exec(path);
  if (match === null) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) ? id : null;
};

export const parseReleaseCompareId = (pathname: string): number | null => {
  const path = normalize(pathname);
  const match = /^\/release\/(\d+)\/compare$/.exec(path);
  if (match === null) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) ? id : null;
};

export const releasePath = (releaseId: number): string => `/release/${releaseId}`;

export const releaseComparePath = (releaseId: number): string => `/release/${releaseId}/compare`;

export const releaseMissingPath = (releaseId: number): string => `/release/${releaseId}/missing`;

export const parseReleaseMissingId = (pathname: string): number | null => {
  const path = normalize(pathname);
  const match = /^\/release\/(\d+)\/missing$/.exec(path);
  if (match === null) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) ? id : null;
};

export type CanonicalPathInput = {
  pathname: string;
  view: AppView;
  huntStage: HuntStage;
  needsYouLane: InboxLane;
  diagnostics: boolean;
};

// Old bookmarks and short paths are rewritten to the URL the app uses today, without changing what is on screen.
export const preferredCanonicalPath = (input: CanonicalPathInput): string => {
  const compareId = parseReleaseCompareId(input.pathname);
  if (compareId !== null) return releaseComparePath(compareId);
  const missingId = parseReleaseMissingId(input.pathname);
  if (missingId !== null) return releaseMissingPath(missingId);
  if (parseReleaseId(input.pathname) !== null) return normalize(input.pathname);

  const path = normalize(input.pathname);
  const legacy = LEGACY_PATHS[path];
  if (legacy !== undefined) {
    switch (legacy) {
      case "library":
        return pathOf("library");
      case "wantlist":
        return pathOf("wantlist");
      case "hunt":
        return pathOfHuntStage(path === "/downloads" ? "transfers" : "queue");
      case "needs-you":
        return pathOfNeedsYouLane(input.needsYouLane);
      case "search":
        return pathOf("search");
      case "settings":
        return "/settings";
      case "diagnostics":
        return "/diagnostics";
      case "handling":
        return pathOf("handling");
      case "help":
        return pathOf("help");
      case "stats":
        return pathOf("stats");
      default: {
        const _never: never = legacy;
        return path;
      }
    }
  }

  if (input.diagnostics) return "/diagnostics";
  if (input.view === "hunt") return pathOfHuntStage(input.huntStage);
  if (input.view === "needs-you") return pathOfNeedsYouLane(input.needsYouLane);
  if (path === "/hunt") return pathOfHuntStage(input.huntStage);
  if (path === pathOf("needs-you")) return pathOfNeedsYouLane(input.needsYouLane);
  return path;
};
