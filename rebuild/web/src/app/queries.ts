import { QueryClient, queryOptions } from "@tanstack/vue-query";

import { commands, type ListRequest } from "@/shared/ipc";

export const releaseKeys = {
  lists: () => ["releases", "list"] as const,
  list: (request: ListRequest) => ["releases", "list", request] as const,
  details: () => ["releases", "detail"] as const,
  detail: (id: number) => ["releases", "detail", id] as const,
};

export const settingsQuery = queryOptions({
  queryKey: ["settings"] as const,
  queryFn: () => commands.getSettings(),
});

export const engineStatusQuery = queryOptions({
  queryKey: ["engine"] as const,
  queryFn: () => commands.getEngineStatus(),
});

/** What asks for a person. Invalidated by every release notice, since a lane comes and goes with release state. */
export const needsYouQuery = queryOptions({
  queryKey: ["needs-you"] as const,
  queryFn: () => commands.getNeedsYou(),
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
      queries: { staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false, retry: false },
    },
  });
