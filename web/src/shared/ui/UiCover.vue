<script setup lang="ts">
import { ref, watch } from "vue";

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
</script>

<template>
  <span class="cover" :data-size="size">
    <img v-if="usable()" :src="url ?? ''" :alt="alt" loading="lazy" decoding="async" @error="broken = true" />
    <span v-else class="placeholder" :aria-hidden="alt === '' ? 'true' : undefined">
      <UiIcon name="album" :size="size === 'lg' || size === 'xl' ? 'lg' : 'md'" />
    </span>
  </span>
</template>

<style scoped>
.cover {
  display: block;
  flex: none;
  overflow: hidden;
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-2);
}

.cover[data-size="md"] {
  width: var(--size-row);
  height: var(--size-row);
}

.cover[data-size="sm"] {
  width: var(--size-row-compact);
  height: var(--size-row-compact);
}

.cover[data-size="lg"] {
  width: var(--size-cover-lg);
  height: var(--size-cover-lg);
}

.cover[data-size="xl"] {
  width: var(--size-cover-xl);
  height: var(--size-cover-xl);
}

img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--color-fg-3);
}
</style>
