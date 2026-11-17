import { QueryClient, queryOptions } from "@tanstack/vue-query";

import { commands, type ListRequest } from "@/shared/ipc";

export const releaseKeys = {
  all: ["releases"] as const,
  lists: () => ["releases", "list"] as const,
  list: (request: ListRequest) => ["releases", "list", request] as const,
  detail: (id: number) => ["releases", "detail", id] as const,
};

export const settingsQuery = queryOptions({
  queryKey: ["settings"] as const,
  queryFn: () => commands.getSettings(),
});

/** Data stays fresh until a backend notice says otherwise: no refetch on focus, no polling. */
export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false, retry: false },
    },
  });
