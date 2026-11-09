import { type ComputedRef, computed, type Ref, shallowRef, toValue, watch } from "vue";
import { useScroll } from "@vueuse/core";

type Options = {
  itemHeight: number | Ref<number> | ComputedRef<number>;
  overscan?: number;
};

type SliceEntry<T> = {
  data: T;
  index: number;
};

const scrollParentOf = (el: HTMLElement): HTMLElement | Window => {
  let node: HTMLElement | null = el.parentElement;
  while (node !== null) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
    node = node.parentElement;
  }
  return window;
};

const visibleSliceInList = (listEl: HTMLElement, height: number): { startPx: number; endPx: number } => {
  const root = scrollParentOf(listEl);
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
// scroll height so layout and “scroll to bottom” stay honest.
export const useVirtualWindowList = <T>(
  items: Ref<readonly T[]> | ComputedRef<readonly T[]>,
  anchor: Ref<HTMLElement | null>,
  options: Options,
): {
  slice: ComputedRef<SliceEntry<T>[]>;
  totalHeight: ComputedRef<number>;
  itemHeight: number;
  rowOffset: (index: number) => number;
} => {
  const itemHeight = computed(() => toValue(options.itemHeight));
  const overscan = options.overscan ?? 8;

  const scrollRoot = shallowRef<HTMLElement | Window>(
    typeof window !== "undefined" ? window : (undefined as unknown as Window),
  );
  watch(
    anchor,
    (el) => {
      scrollRoot.value = el === null ? window : scrollParentOf(el);
    },
    { flush: "post", immediate: true },
  );

  const { y: scrollY } = useScroll(scrollRoot);

  const totalHeight = computed(() => items.value.length * itemHeight.value);

  const range = computed(() => {
    const count = items.value.length;
    if (count === 0) return { from: 0, to: 0 };

    scrollY.value;
    const el = anchor.value;
    if (el === null) return { from: 0, to: Math.min(count, 24) };

    const height = totalHeight.value;
    const { startPx, endPx } = visibleSliceInList(el, height);
    if (endPx <= startPx) return { from: 0, to: 0 };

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

  return { slice, totalHeight, itemHeight: itemHeight.value, rowOffset };
};
