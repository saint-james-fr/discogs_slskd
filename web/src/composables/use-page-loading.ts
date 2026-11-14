import { readonly, shallowRef } from "vue";

// A skeleton behind every page for the gap a switch makes: the old list is already gone, the new one is still
// crossing the network. It waits before showing (a load that lands in 60 ms should not flash) and stays up about
// 0.3 s (a skeleton that appears and vanishes in one frame reads as a glitch, not as progress).
const SHOW_AFTER_MS = 120;
const MIN_VISIBLE_MS = 320;
// Nothing on screen takes longer than this. A cover that is still up after it was raised by a path that never
// called endPageLoad is a bug, but leaving the app blank is worse than showing a page that is about to fill in, so
// it falls back down. Every real load ends itself well before this.
const MAX_VISIBLE_MS = 2_500;

// shallowRef, not ref: a deep ref would be unwrapped again on every template read, and the template only needs
// the boolean itself.
const isLoading = shallowRef(false);
let showHandle: ReturnType<typeof setTimeout> | null = null;
let hideHandle: ReturnType<typeof setTimeout> | null = null;
let ceilingHandle: ReturnType<typeof setTimeout> | null = null;
let shownAt = 0;

const clearCeiling = (): void => {
  if (ceilingHandle !== null) {
    clearTimeout(ceilingHandle);
    ceilingHandle = null;
  }
};

const raise = (): void => {
  clearCeiling();
  shownAt = Date.now();
  isLoading.value = true;
  ceilingHandle = setTimeout(() => {
    ceilingHandle = null;
    hideHandle = null;
    isLoading.value = false;
  }, MAX_VISIBLE_MS);
};

// `immediate` is for a navigation the user just made: the old page's rows are still on screen until the new read
// lands, so the skeleton has to come up in the same frame rather than after the grace period. The grace period is
// for loads with nothing to cover (a filter change on a list that is already showing).
export const beginPageLoad = (immediate = false): void => {
  if (hideHandle !== null) {
    clearTimeout(hideHandle);
    hideHandle = null;
  }
  if (isLoading.value) return;
  if (immediate) {
    if (showHandle !== null) {
      clearTimeout(showHandle);
      showHandle = null;
    }
    raise();
    return;
  }
  if (showHandle !== null) return;
  showHandle = setTimeout(() => {
    showHandle = null;
    raise();
  }, SHOW_AFTER_MS);
};

export const endPageLoad = (): void => {
  if (showHandle !== null) {
    clearTimeout(showHandle);
    showHandle = null;
  }
  if (!isLoading.value) {
    clearCeiling();
    return;
  }
  const remaining = MIN_VISIBLE_MS - (Date.now() - shownAt);
  if (remaining <= 0) {
    clearCeiling();
    isLoading.value = false;
    return;
  }
  if (hideHandle !== null) return;
  hideHandle = setTimeout(() => {
    hideHandle = null;
    clearCeiling();
    isLoading.value = false;
  }, remaining);
};

// True while a switch is in flight.
export const pageSwitching = readonly(isLoading);
