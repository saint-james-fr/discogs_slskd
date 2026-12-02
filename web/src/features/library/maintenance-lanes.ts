import type { LocationQuery } from "vue-router";

import type { TabItem } from "@/shared/ui/UiTabRow.vue";

const queryString = (routeQuery: LocationQuery, key: string): string | undefined => {
  const raw = routeQuery[key];
  if (raw === undefined || raw === null) {
    return undefined;
  }
  const text = Array.isArray(raw) ? raw[0] : raw;
  return text ?? undefined;
};

const MAINTENANCE_LANES = [
  "names",
  "broken",
  "missing",
  "untracked",
  "orphans",
  "extra",
  "dupes",
  "plan",
] as const;
export type MaintenanceLane = (typeof MAINTENANCE_LANES)[number];

export type MaintenanceTabItem = Omit<TabItem, "key"> & { readonly key: MaintenanceLane };

const LANE_LABELS: Record<MaintenanceLane, string> = {
  names: "Names & tags",
  broken: "Broken files",
  missing: "Rescue missing",
  untracked: "Untracked",
  orphans: "Orphan folders",
  extra: "Extra in folder",
  dupes: "Duplicates",
  plan: "Bulk plan",
};

const isMaintenanceLane = (value: string | undefined): value is MaintenanceLane =>
  value !== undefined && (MAINTENANCE_LANES as readonly string[]).includes(value);

export const maintenanceLaneQuery = (routeQuery: LocationQuery): MaintenanceLane | undefined => {
  const text = queryString(routeQuery, "lane");
  return text !== undefined && isMaintenanceLane(text) ? text : undefined;
};

export const queryForMaintenanceLane = (
  lane: MaintenanceLane,
  release: number | null,
): Record<string, string> => {
  const query: Record<string, string> = { lane };
  if (release !== null) {
    query.release = String(release);
  }
  return query;
};

export const maintenanceTabItems = (
  counts: Record<MaintenanceLane, number>,
  release: number | null,
): MaintenanceTabItem[] =>
  MAINTENANCE_LANES.map((key): MaintenanceTabItem => ({
    key,
    label: LANE_LABELS[key],
    to: { name: "library-maintenance", query: queryForMaintenanceLane(key, release) },
    count: counts[key],
    disabled: key === "plan" ? counts.plan === 0 : counts[key] === 0,
  }));

export const defaultMaintenanceLane = (tabs: readonly MaintenanceTabItem[]): MaintenanceLane => {
  const first = tabs.find((tab) => !tab.disabled);
  return first?.key ?? "names";
};
