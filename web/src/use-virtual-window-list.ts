import { type ComputedRef, computed, type Ref, toValue } from "vue";
import { useWindowScroll } from "@vueuse/core";

type Options = {
  itemHeight: number | Ref<number> | ComputedRef<number>;
  overscan?: number;
};

type SliceEntry<T> = {
  data: T;
  index: number;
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
  const { y: scrollY } = useWindowScroll();

  const totalHeight = computed(() => items.value.length * itemHeight.value);

  const range = computed(() => {
    const count = items.value.length;
    if (count === 0) return { from: 0, to: 0 };

    // Recompute on every scroll; measure the list fresh — a cached rect was still rendering row 0 mid-list.
    scrollY.value;

    const el = anchor.value;
    if (el === null) return { from: 0, to: Math.min(count, 24) };

    const viewHeight = typeof window !== "undefined" ? window.innerHeight : 800;
    const listTopInView = el.getBoundingClientRect().top;
    const height = totalHeight.value;

    if (listTopInView >= viewHeight) return { from: 0, to: 0 };

    const startPx = Math.max(0, -listTopInView);
    const endPx = Math.min(height, viewHeight - listTopInView);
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
