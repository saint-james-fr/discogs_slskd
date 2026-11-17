import { computed, useAttrs } from "vue";

/** For primitives whose root wraps a native control: `class` and `style` place the root, everything else
 * (`name`, `autocomplete`, `required`, listeners…) belongs to the control. Use with `inheritAttrs: false`. */
export const useSplitAttrs = () => {
  const attrs = useAttrs();
  const root = computed(() => ({ class: attrs.class, style: attrs.style }));
  const control = computed(() =>
    Object.fromEntries(Object.entries(attrs).filter(([name]) => name !== "class" && name !== "style")),
  );
  return { root, control };
};
