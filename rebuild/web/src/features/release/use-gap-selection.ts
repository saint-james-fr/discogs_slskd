import { computed, ref } from "vue";

import type { TrackRow } from "@/shared/ipc";

/** A track the release is still trying to get: wanted, missing, and therefore in P8's hunt loop. */
export const isGap = (track: TrackRow) => track.wanted && !track.filed;

/**
 * The release page's gap selection. P8 replaced the old "incomplete album" lanes with one per-track loop, so the
 * page needs one thing the old table could not say: which gaps you have picked, and the counts the action band
 * and the row checkboxes both read.
 */
export const useGapSelection = (tracks: () => readonly TrackRow[]) => {
  const picked = ref(new Set<string>());

  /** The gaps in tracklist order. Recomputed from the view, so a filed track drops out on the next notice. */
  const gaps = computed(() => tracks().filter(isGap));

  /** Forgets positions that are no longer gaps — filed, unticked, or gone with a new tracklist. */
  const reconcile = () => {
    const live = new Set(gaps.value.map((track) => track.position));
    const kept = [...picked.value].filter((position) => live.has(position));
    if (kept.length !== picked.value.size) {
      picked.value = new Set(kept);
    }
  };

  const isPicked = (position: string) => picked.value.has(position);

  const toggle = (position: string) => {
    const next = new Set(picked.value);
    if (!next.delete(position)) {
      next.add(position);
    }
    picked.value = next;
  };

  const allPicked = computed(
    () => gaps.value.length > 0 && gaps.value.every((track) => picked.value.has(track.position)),
  );

  const toggleAll = () => {
    picked.value = allPicked.value ? new Set() : new Set(gaps.value.map((track) => track.position));
  };

  /** Selection in tracklist order, which is the order the download request sends. */
  const pickedPositions = computed(() =>
    gaps.value.filter((track) => picked.value.has(track.position)).map((track) => track.position),
  );

  return {
    gaps,
    count: computed(() => gaps.value.length),
    pickedCount: computed(() => pickedPositions.value.length),
    pickedPositions,
    allPicked,
    isPicked,
    toggle,
    toggleAll,
    reconcile,
  };
};
