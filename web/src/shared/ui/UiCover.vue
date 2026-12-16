<script setup lang="ts">
import { computed, ref, watch } from "vue";

import UiIcon from "./UiIcon.vue";

/**
 * Cover art with a fallback that holds its space.
 *
 * Three states, one box: a URL that loads, a URL that 404s, and no URL at all. All three occupy the same footprint, so
 * a release without art on Discogs does not shift the header or shrink a row. The fallback is a disc glyph on the panel
 * tone rather than an empty grey square, which read as a missing image rather than as "this release has none".
 */
const {
  url,
  alt = "",
  size = "md",
} = defineProps<{
  url: string | null | undefined;
  /** Empty for a row, where the title beside it already says which release this is. */
  alt?: string;
  /** `sm` is the compact row: the art shrinks with the row instead of overflowing into the one below. */
  size?: "sm" | "md" | "lg" | "xl";
}>();

/** A 404 from Discogs is common enough to be normal: the release simply has no artwork. */
const broken = ref(false);

// A recycled component (a list row reused for another release) must try the new URL rather than remember the old
// failure.
watch(
  () => url,
  () => {
    broken.value = false;
  },
);

const usable = () => url != null && url !== "" && !broken.value;

/** The size tokens drive both dimensions, so a row and its art cannot disagree about how tall they are. */
const sizeClass = computed(() => {
  switch (size) {
    case "sm":
      return "size-(--size-row-compact)";
    case "md":
      return "size-(--size-row)";
    case "lg":
      return "size-(--size-cover-lg)";
    case "xl":
      return "size-(--size-cover-xl)";
    default: {
      const unhandled: never = size;
      return unhandled;
    }
  }
});
</script>

<template>
  <span
    class="cover block shrink-0 overflow-hidden rounded-sm bg-panel-3"
    :data-size="size"
    :class="sizeClass"
  >
    <!-- Fill the box: an unsized <img> draws at its natural size and the box clips it to one corner. -->
    <!-- Discogs thumbs are external (issue #78 P4): lazy + low priority so a 100-row Collection page does not
         contend with `/api` on cold load. Not proxied — network panel noise is expected when filtering Img. -->
    <img
      v-if="usable()"
      class="h-full w-full object-cover"
      :src="url ?? ''"
      :alt="alt"
      loading="lazy"
      decoding="async"
      fetchpriority="low"
      @error="broken = true"
    />
    <span
      v-else
      class="placeholder flex h-full w-full items-center justify-center text-fg-3"
      :aria-hidden="alt === '' ? 'true' : undefined"
    >
      <UiIcon name="album" :size="size === 'lg' || size === 'xl' ? 'lg' : 'md'" />
    </span>
  </span>
</template>
