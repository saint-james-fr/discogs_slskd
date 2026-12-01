import { shallowRef } from "vue";
import type { LocationQuery, RouteLocationRaw } from "vue-router";

/** The three library lists. Each remembers its own filters, sort and page. */
export type ListName = "library" | "wantlist" | "other";

type Memory = { lists: Partial<Record<ListName, LocationQuery>>; last: ListName | null };

/** The key is versioned: a query shape that changes can be ignored rather than misread. */
const KEY = "darksoulseek.list-memory.v1";

const empty = (): Memory => ({ lists: {}, last: null });

export const isListName = (value: unknown): value is ListName =>
  value === "library" || value === "wantlist" || value === "other";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const load = (): Memory => {
  if (typeof localStorage === "undefined") {
    return empty();
  }
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!isRecord(parsed)) {
      return empty();
    }
    const lists: Partial<Record<ListName, LocationQuery>> = {};
    if (isRecord(parsed.lists)) {
      for (const name of ["library", "wantlist", "other"] as const) {
        const query = parsed.lists[name];
        if (isRecord(query)) {
          lists[name] = query as LocationQuery;
        }
      }
    }
    return { lists, last: isListName(parsed.last) ? parsed.last : null };
  } catch {
    return empty();
  }
};

const state = shallowRef<Memory>(load());

const persist = () => {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify(state.value));
  }
};

/**
 * Records a list page's address. The rail links read it back, so leaving Collection for Settings and returning
 * lands on the same filters, sort and page instead of resetting them. The last list is kept for the release page's
 * fallback "back" when there is no history entry to pop.
 */
export const rememberListQuery = (name: ListName, query: LocationQuery) => {
  const same = JSON.stringify(state.value.lists[name] ?? {}) === JSON.stringify(query);
  if (same && state.value.last === name) {
    return;
  }
  state.value = {
    lists: { ...state.value.lists, [name]: query },
    last: name,
  };
  persist();
};

export const rememberedListQuery = (name: ListName): LocationQuery => state.value.lists[name] ?? {};

/** The rail's address for a list: the last filters when it has any, a plain route otherwise. */
export const listLink = (name: ListName): RouteLocationRaw => {
  const query = rememberedListQuery(name);
  return Object.keys(query).length > 0 ? { name, query } : { name };
};

/** The list the reader was last on, for a page that cannot pop history. */
export const lastListLink = (): RouteLocationRaw =>
  state.value.last === null ? { name: "library" } : listLink(state.value.last);

/** Tests only: forget everything recorded in this window. */
export const resetListMemory = () => {
  state.value = empty();
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(KEY);
  }
};
