import { type ComputedRef, computed, type Ref, ref, shallowRef, toValue, watch } from "vue";
import {
  tryOnScopeDispose,
  useEventListener,
  useMediaQuery,
  useResizeObserver,
} from "@vueuse/core";

// Below this width `.release-grid` stacks into several lines (release-row.css), so rows no longer share
// one height. Pixels are the only thing this list can position by, so narrow layouts render every row.
const STACKED_LAYOUT_QUERY = "(max-width: 640px)";

type Options = {
  itemHeight: number | Ref<number> | ComputedRef<number>;
  overscan?: number;
  /** Scrollport for the list. Defaults to `.main` so virtual rows track app scroll, not `window`. */
  scrollRoot?: Ref<HTMLElement | null>;
};

type SliceEntry<T> = {
  data: T;
  index: number;
};

const mainScrollEl = (): HTMLElement | null =>
  typeof document !== "undefined" ? document.querySelector<HTMLElement>(".main") : null;

const scrollParentOf = (el: HTMLElement): HTMLElement | Window => {
  let node: HTMLElement | null = el.parentElement;
  while (node !== null) {
    // `#app` scrolls only during first-run setup. Lists always live in `.main`.
    if (node.id === "app") {
      node = node.parentElement;
      continue;
    }
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
    node = node.parentElement;
  }
  return mainScrollEl() ?? window;
};

const visibleSliceInList = (
  listEl: HTMLElement,
  height: number,
  root: HTMLElement | Window,
): { startPx: number; endPx: number } => {
  const clipRect =
    root === window
      ? { top: 0, bottom: window.innerHeight }
      : (() => {
          const r = (root as HTMLElement).getBoundingClientRect();
          return { top: r.top, bottom: r.bottom };
        })();

  const listRect = listEl.getBoundingClientRect();
  const visibleTop = Math.max(clipRect.top, listRect.top);
  const visibleBottom = Math.min(clipRect.bottom, listRect.bottom);
  const visibleHeight = Math.max(0, visibleBottom - visibleTop);
  const startPx = Math.max(0, visibleTop - listRect.top);
  const endPx = Math.min(height, startPx + visibleHeight);
  return { startPx, endPx };
};

// Renders only the rows that overlap the viewport while the page scrolls. The list element keeps the full
// scroll height so layout and “scroll to bottom” stay honest. On the stacked mobile layout rows have no
// shared height, so every row is rendered in normal flow instead (see STACKED_LAYOUT_QUERY).
export const useVirtualWindowList = <T>(
  items: Ref<readonly T[]> | ComputedRef<readonly T[]>,
  anchor: Ref<HTMLElement | null>,
  options: Options,
): {
  slice: ComputedRef<SliceEntry<T>[]>;
  listStyle: ComputedRef<Record<string, string> | undefined>;
  rowStyle: (index: number) => Record<string, string> | undefined;
} => {
  const itemHeight = computed(() => toValue(options.itemHeight));
  const overscan = options.overscan ?? 8;
  // Stacked rows have no shared height, so absolute offsets would make them overlap. Render them all and
  // let the list size itself instead.
  // ponytail: mobile renders every row (up to the 500-row fetch cap); measure per-row heights if that stutters.
  const isStacked = useMediaQuery(STACKED_LAYOUT_QUERY);

  const resolveScrollRoot = (el: HTMLElement | null): HTMLElement | Window => {
    const explicit = options.scrollRoot?.value ?? null;
    if (explicit !== null) return explicit;
    if (el !== null) return scrollParentOf(el);
    return mainScrollEl() ?? window;
  };

  const scrollRoot = shallowRef<HTMLElement | Window>(
    typeof window !== "undefined" ? resolveScrollRoot(null) : (undefined as unknown as Window),
  );
  watch(
    () => [anchor.value, options.scrollRoot?.value ?? null] as const,
    ([el]) => {
      scrollRoot.value = resolveScrollRoot(el);
    },
    { flush: "post", immediate: true },
  );

  // Rects are non-reactive and only final after paint, so the slice is re-measured on a frame whenever the
  // list could have moved or resized. Scroll alone is not enough: a header filling in above the list, a facet
  // panel opening, or the window growing all shift the viewport without a scroll event, which left the first
  // slice short with blank space under it until the user scrolled.
  const measureTick = ref(0);
  let measureQueued = false;
  const measure = (): void => {
    measureQueued = false;
    measureTick.value += 1;
  };
  const settle = (): void => {
    if (measureQueued) return;
    measureQueued = true;
    requestAnimationFrame(() => requestAnimationFrame(measure));
  };
  // Scroll changes which rows are visible; the size of either box changes how many. Both need the tick.
  useEventListener(scrollRoot, "scroll", measure);
  useResizeObserver(
    computed(() => (scrollRoot.value instanceof HTMLElement ? scrollRoot.value : null)),
    settle,
  );
  useResizeObserver(anchor, settle);
  // Shifted by content above it: the list keeps its size, so ResizeObserver stays silent.
  const listShiftObserver =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(settle, { threshold: [0, 0.01, 0.5, 1] });
  watch(
    [anchor, isStacked, itemHeight, () => items.value.length],
    () => {
      listShiftObserver?.disconnect();
      if (anchor.value !== null) listShiftObserver?.observe(anchor.value);
      settle();
    },
    { flush: "post", immediate: true },
  );
  tryOnScopeDispose(() => {
    listShiftObserver?.disconnect();
  });

  const totalHeight = computed(() => items.value.length * itemHeight.value);

  const range = computed(() => {
    const count = items.value.length;
    if (count === 0) return { from: 0, to: 0 };
    if (isStacked.value) return { from: 0, to: count };

    measureTick.value;
    const el = anchor.value;
    if (el === null) return { from: 0, to: 0 };

    const height = totalHeight.value;
    const { startPx, endPx } = visibleSliceInList(el, height, scrollRoot.value);
    // Intersection can be zero while the list still has data (scroll parent mismatch, banner layout).
    if (endPx <= startPx) return { from: 0, to: Math.min(count, 24) };

    const h = itemHeight.value;
    const from = Math.max(0, Math.floor(startPx / h) - overscan);
    const to = Math.min(count, Math.ceil(endPx / h) + overscan);
    return { from, to: Math.max(from, to) };
  });

  const slice = computed(() =>
    items.value.slice(range.value.from, range.value.to).map((data, offset) => ({
      data,
      index: range.value.from + offset,
    })),
  );

  const rowOffset = (index: number): number => index * itemHeight.value;

  const listStyle = computed<Record<string, string> | undefined>(() => {
    if (isStacked.value || anchor.value === null) return undefined;
    return { height: `${totalHeight.value}px` };
  });

  const rowStyle = (index: number): Record<string, string> | undefined =>
    isStacked.value
      ? undefined
      : { position: "absolute", top: `${rowOffset(index)}px`, left: "0", right: "0" };

  return { slice, listStyle, rowStyle };
};
