<script setup lang="ts">
import { computed } from "vue";

export type CountTone = "neutral" | "accent" | "ok";

const { value, tone = "neutral" } = defineProps<{
  value: number;
  tone?: CountTone;
  /** The surrounding label already says the number, so screen readers skip this one. */
  decorative?: boolean;
}>();

const MAX_SHOWN = 999;

const shown = computed(() => (value > MAX_SHOWN ? `${String(MAX_SHOWN)}+` : String(value)));
</script>

<template>
  <span class="count" :data-tone="tone" :aria-hidden="decorative ? 'true' : undefined">{{ shown }}</span>
</template>

<style scoped>
.count {
  display: inline-block;
  min-width: var(--size-icon-lg);
  padding-inline: var(--space-xs);
  border-radius: var(--radius-xs);
  background-color: var(--color-panel-3);
  color: var(--color-fg-on-raised);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-caption);
  text-align: center;
}

.count[data-tone="accent"] {
  background-color: var(--color-accent-soft);
  color: var(--color-on-accent-soft);
}

.count[data-tone="ok"] {
  background-color: var(--color-ok-soft);
  color: var(--color-ok);
}
</style>
