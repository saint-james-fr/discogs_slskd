import type { DatabaseSync } from "node:sqlite";

import { RELEASE_STATUS } from "../db/schema.ts";
import type { SelectionFilter } from "../releases/list-releases.ts";
import { readSetting, writeSetting } from "./store.ts";

export type AutoHuntSettings = {
  enabled: boolean;
  filter: SelectionFilter;
  // Also work the Discogs wantlist, not just the collection. Off by default: an unattended hunt should not reach
  // records the user does not own unless they said so. A scope, not a filter, so it is stored on its own key.
  includeWantlist: boolean;
};

const ENABLED_KEY = "auto_hunt_enabled";
const FILTER_KEY = "auto_hunt_filter";
const INCLUDE_WANTLIST_KEY = "auto_hunt_include_wantlist";

const emptyFilter = (): SelectionFilter => ({});

/** Older auto UI always saved `not_searched`; that blocked failed and no-good-match from auto top-up. */
const normalizeAutoHuntFilter = (filter: SelectionFilter): SelectionFilter => {
  if (
    filter.status === RELEASE_STATUS.not_searched &&
    filter.statuses === undefined &&
    filter.q === undefined &&
    filter.letter === undefined &&
    filter.decades === undefined &&
    filter.genres === undefined &&
    filter.styles === undefined &&
    filter.wantlist === undefined
  ) {
    return {};
  }
  return filter;
};

const parseFilterJson = (raw: string | null): SelectionFilter => {
  if (raw === null || raw.trim() === "") return emptyFilter();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return emptyFilter();
    return normalizeAutoHuntFilter(parsed as SelectionFilter);
  } catch {
    return emptyFilter();
  }
};

export const loadAutoHuntSettings = (db: DatabaseSync): AutoHuntSettings => ({
  enabled: readSetting(db, ENABLED_KEY) === "on",
  filter: normalizeAutoHuntFilter(parseFilterJson(readSetting(db, FILTER_KEY))),
  includeWantlist: readSetting(db, INCLUDE_WANTLIST_KEY) === "on",
});

export const saveAutoHuntSettings = (
  db: DatabaseSync,
  patch: Partial<{ enabled: boolean; filter: SelectionFilter; includeWantlist: boolean }>,
): AutoHuntSettings => {
  if (patch.enabled !== undefined) writeSetting(db, ENABLED_KEY, patch.enabled ? "on" : "off");
  if (patch.filter !== undefined) writeSetting(db, FILTER_KEY, JSON.stringify(patch.filter));
  if (patch.includeWantlist !== undefined) {
    writeSetting(db, INCLUDE_WANTLIST_KEY, patch.includeWantlist ? "on" : "off");
  }
  return loadAutoHuntSettings(db);
};
