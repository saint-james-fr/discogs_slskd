import { QueryClient } from "@tanstack/vue-query";

export const releaseKeys = {
  all: ["releases"] as const,
  list: () => ["releases", "list"] as const,
  detail: (id: number) => ["releases", "detail", id] as const,
};

/** Data stays fresh until a backend notice says otherwise: no refetch on focus, no polling. */
export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false, retry: false },
    },
  });
