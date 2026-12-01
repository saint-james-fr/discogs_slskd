<script setup lang="ts">
import { computed } from "vue";

import type { QualityTierDto } from "@/shared/ipc";
import { tierLabel, type QualityBand } from "@/shared/quality-tier";
import UiIcon from "@/shared/ui/UiIcon.vue";

const { tier, band, label } = defineProps<{
  tier: QualityTierDto;
  /** Where the tier sits against the user's floor: green above, yellow at, orange below. */
  band: QualityBand;
  /** The exact thing being badged — a file's `FLAC 16/44` — when the tier alone is not enough. */
  label?: string;
}>();

const text = computed(() => label ?? tierLabel[tier]);
const description = computed(() => {
  switch (band) {
    case "below":
      return `${text.value}, below your quality floor`;
    case "at":
      return `${text.value}, at your quality floor`;
    case "above":
      return text.value;
    default: {
      const unhandled: never = band;
      return unhandled;
    }
  }
});
</script>

<template>
  <span
    class="quality-badge"
    :data-band="band"
    :title="description"
    :aria-label="band === 'above' ? undefined : description"
  >
    <span v-if="band === 'below'" class="floor-icon"><UiIcon name="alert" size="sm" /></span>
    {{ text }}
  </span>
</template>

<style scoped>
/* Green above the user's floor, yellow at it, orange below. The tier label always says which format it is. */
.quality-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: var(--space-2xs);
  max-width: 100%;
  overflow: hidden;
  padding: 0 var(--space-sm);
  border: var(--border-hairline) solid var(--quality-line);
  border-radius: var(--radius-pill);
  background-color: var(--quality-soft);
  color: var(--quality-fg);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-caption);
  text-overflow: ellipsis;
  vertical-align: middle;
  white-space: nowrap;
}

.quality-badge[data-band="above"] {
  --quality-fg: var(--color-ok);
  --quality-soft: var(--color-ok-soft);
  --quality-line: var(--color-ok-line);
}

.quality-badge[data-band="at"] {
  --quality-fg: var(--color-warn);
  --quality-soft: var(--color-warn-soft);
  --quality-line: var(--color-warn-line);
}

.quality-badge[data-band="below"] {
  --quality-fg: var(--color-quality-below);
  --quality-soft: var(--color-quality-below-soft);
  --quality-line: var(--color-quality-below-line);
}

.floor-icon {
  display: inline-flex;
  flex: none;
}
</style>
