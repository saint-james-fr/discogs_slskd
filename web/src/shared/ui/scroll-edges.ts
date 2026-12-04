import { onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";

/**
 * Whether a horizontal strip has content hidden to its left or right. The strip fades that edge, so a partially cut
 * chip reads as "there is more" rather than as a rendering mistake.
 *
 * The state follows scrolls, viewport changes and content changes: a tab's count growing can push the strip past its
 * box without any scroll or resize event firing.
 */
export const useScrollEdges = (element: Ref<HTMLElement | null>) => {
  const start = ref(false);
  const end = ref(false);

  const update = () => {
    const strip = element.value;
    if (!strip) {
      return;
    }
    start.value = strip.scrollLeft > 1;
    end.value = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
  };

  let content: MutationObserver | null = null;
  let box: ResizeObserver | null = null;

  // The strip can be inside a `v-if` that renders after the data arrives: track it, don't only look at it at mount.
  watch(
    element,
    (strip) => {
      content?.disconnect();
      box?.disconnect();
      if (!strip) {
        return;
      }
      if (typeof MutationObserver === "function") {
        content = new MutationObserver(update);
        content.observe(strip, { childList: true, characterData: true, subtree: true });
      }
      if (typeof ResizeObserver === "function") {
        box = new ResizeObserver(update);
        box.observe(strip);
      }
      update();
    },
    { immediate: true, flush: "post" },
  );

  onMounted(() => {
    window.addEventListener("resize", update);
  });

  onBeforeUnmount(() => {
    window.removeEventListener("resize", update);
    content?.disconnect();
    box?.disconnect();
  });

  return { start, end, update };
};
