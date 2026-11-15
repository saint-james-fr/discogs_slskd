import {
  computed,
  inject,
  onMounted,
  onScopeDispose,
  provide,
  ref,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from "vue";
import { useDebounceFn } from "@vueuse/core";

import { fetchGapScout, type GapScoutSnapshot } from "../api.ts";
import { liveKey } from "../live/use-live.ts";

export type GapScoutBadge = {
  tone: "active" | "attention";
  text: string;
  title?: string;
};

export type GapScoutStatus = {
  snapshot: Ref<GapScoutSnapshot | null>;
  headerBadge: ComputedRef<GapScoutBadge | null>;
  releaseBadge: (releaseId: number) => string | null;
  reload: () => Promise<void>;
};

const gapScoutStatusKey: InjectionKey<GapScoutStatus> = Symbol("gapScoutStatus");

export const useGapScoutStatusProvider = (): GapScoutStatus => {
  const snapshot = ref<GapScoutSnapshot | null>(null);

  const load = async (): Promise<void> => {
    try {
      snapshot.value = await fetchGapScout();
    } catch {
      // Keep the last snapshot when the poll fails.
    }
  };

  const loadDebounced = useDebounceFn(load, 200, { maxWait: 800 });

  onMounted(() => {
    void load();
    const live = inject(liveKey);
    if (live === undefined) return;
    const unsubscribe = live.subscribe({
      kinds: ["release", "batch", "activity"],
      onChange: () => void loadDebounced(),
      onResync: () => void loadDebounced(),
    });
    onScopeDispose(unsubscribe);
  });

  const headerBadge = computed((): GapScoutBadge | null => {
    const data = snapshot.value;
    if (data === null || !data.scoutEnabled || data.backlog === 0) return null;
    if (data.activity === "hunting") {
      return {
        tone: "active",
        text: data.activityLabel !== null ? `Scout hunting · ${data.activityLabel}` : "Scout hunting",
      };
    }
    if (data.activity === "paused" && data.pausedReason !== null) {
      return { tone: "attention", text: "Scout waiting", title: data.pausedReason };
    }
    return null;
  });

  const releaseBadge = (releaseId: number): string | null => {
    const data = snapshot.value;
    if (data === null || !data.scoutEnabled || data.activity !== "hunting") return null;
    if (data.huntingReleaseId !== releaseId) return null;
    return "Scout hunting";
  };

  const status: GapScoutStatus = { snapshot, headerBadge, releaseBadge, reload: load };
  provide(gapScoutStatusKey, status);
  return status;
};

export const useGapScoutStatus = (): GapScoutStatus | null => inject(gapScoutStatusKey, null);