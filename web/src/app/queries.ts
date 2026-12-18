import { keepPreviousData, QueryClient, queryOptions, useQuery } from "@tanstack/vue-query";
import { computed } from "vue";

import { commands, type ListRequest, type QualityTierDto } from "@/shared/ipc";
import { TIERS, qualityBand, type QualityBand } from "@/shared/quality-tier";
export const releaseKeys = {
  lists: () => ["releases", "list"] as const,
  list: (request: ListRequest) => ["releases", "list", request] as const,
  details: () => ["releases", "detail"] as const,
  detail: (id: number) => ["releases", "detail", id] as const,
};

/** The Transfers page's one query for every in-flight file; notices and cancellations refresh it. */
export const transfersDetailsKey = ["transfers", "details"] as const;

/**
 * The build and, when a dev flow started this app, the two axes it resolved. Static for the life of the process, so
 * one read per session is enough.
 */
export const appInfoQuery = queryOptions({
  queryKey: ["app-info"] as const,
  queryFn: () => commands.getAppInfo(),
  staleTime: Infinity,
});

/** Soft GitHub manifest check. Cached for a day; Help can refetch on demand. */
export const updateCheckQuery = queryOptions({
  queryKey: ["update-check"] as const,
  queryFn: () => commands.checkForUpdate(),
  staleTime: 24 * 60 * 60 * 1000,
  retry: false,
});

export const settingsQuery = queryOptions({
  queryKey: ["settings"] as const,
  queryFn: () => commands.getSettings(),
});

/**
 * The floor and the user's tier order, read once per page from the cached settings. Badge colors are relative to
 * the floor, so every quality badge on a page must answer from the same order.
 */
export const useQualityBands = () => {
  const settings = useQuery(settingsQuery);
  const tierOrder = computed(() => settings.data.value?.preferences.tierOrder ?? TIERS);
  return {
    tierOrder,
    bandFor: (tier: QualityTierDto): QualityBand => {
      const preferences = settings.data.value?.preferences;
      return qualityBand(preferences?.tierOrder ?? TIERS, tier, preferences?.qualityFloor ?? null);
    },
  };
};

/**
 * `engine_changed` is the only push this query gets, and it fires on a *change*. An engine that reached `ready` before
 * the window's first read would never announce again, and one failed read would stay failed for the session (the
 * client runs `retry: false`, `staleTime: Infinity`). Asking again on mount is what recovers both.
 */
export const engineStatusQuery = queryOptions({
  queryKey: ["engine"] as const,
  queryFn: () => commands.getEngineStatus(),
  refetchOnMount: "always",
});

/** What asks for a person. Invalidated by every release notice, since a lane comes and goes with release state. */
export const needsYouQuery = queryOptions({
  queryKey: ["needs-you"] as const,
  queryFn: () => commands.getNeedsYou(),
});

/** The failures the app is retrying on its own (10.3). Its own query: those releases are not transferring. */
export const handlingQuery = queryOptions({
  queryKey: ["handling"] as const,
  queryFn: () => commands.getHandling(),
});

/** The background queue. `release_changed` is also sent when a job is claimed or finishes, so this stays live. */
export const jobsQuery = queryOptions({
  queryKey: ["jobs"] as const,
  queryFn: () => commands.getJobs(),
});

/**
 * The rail's library counts, and nothing else: one read with no filters and no rows (`limit: 0`), so the facets answer
 * "how many in the collection, how many on the wantlist" without a second command. Same key shape as a list, so a
 * release notice refreshes it with the list it sits beside.
 */
const RAIL_COUNTS_REQUEST: ListRequest = {
  scope: null,
  status: null,
  incomplete: false,
  genre: null,
  style: null,
  decade: null,
  letter: null,
  text: null,
  sort: "artist",
  offset: 0,
  limit: 0,
};

export const railCountsQuery = queryOptions({
  queryKey: releaseKeys.list(RAIL_COUNTS_REQUEST),
  queryFn: () => commands.listReleases(RAIL_COUNTS_REQUEST),
});

/** The auto stages: switches, window, what blocks them, and what a pass would do. */
export const autoQuery = queryOptions({
  queryKey: ["auto"] as const,
  queryFn: () => commands.getAuto(),
});

/** Data stays fresh until a backend notice says otherwise: no refetch on focus, no polling. */
export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: Number.POSITIVE_INFINITY,
        refetchOnWindowFocus: false,
        retry: false,
        // A notice invalidation refetches in the background; the last good page stays on screen.
        placeholderData: keepPreviousData,
      },
    },
  });
