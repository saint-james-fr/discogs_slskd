import type { LocationQuery } from "vue-router";

export const releaseFromRoute = (routeQuery: LocationQuery): number | null => {
  const raw = routeQuery.release;
  if (raw === undefined || raw === null) {
    return null;
  }
  const text = Array.isArray(raw) ? raw[0] : raw;
  if (text === null || text === undefined) {
    return null;
  }
  const id = Number(text);
  return Number.isInteger(id) && id > 0 ? id : null;
};
