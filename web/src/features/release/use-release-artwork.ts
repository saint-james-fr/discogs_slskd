import { useQuery } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue } from "vue";

import { commands } from "@/shared/ipc";

export const releaseArtworkKey = (releaseId: number) => ["release-artwork", releaseId] as const;

/** Disk scan is expensive; keep results for the session unless something invalidates them. */
const ARTWORK_STALE_MS = Number.POSITIVE_INFINITY;

export const useReleaseArtwork = (releaseId: MaybeRefOrGetter<number>, active: MaybeRefOrGetter<boolean>) =>
  useQuery({
    queryKey: computed(() => releaseArtworkKey(toValue(releaseId))),
    queryFn: () => commands.scanReleaseArtwork(toValue(releaseId)),
    enabled: computed(() => toValue(active)),
    staleTime: ARTWORK_STALE_MS,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
