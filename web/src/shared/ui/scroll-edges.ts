import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";

/**
 * Whether a horizontal strip has content hidden to its left or right. The strip fades that edge, so a partially cut
 * chip reads as "there is more" rather than as a rendering mistake.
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

  onMounted(() => {
    update();
    window.addEventListener("resize", update);
  });
  onBeforeUnmount(() => {
    window.removeEventListener("resize", update);
  });

  return { start, end, update };
};
