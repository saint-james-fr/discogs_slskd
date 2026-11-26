<script setup lang="ts">
import UiIcon from "@/shared/ui/UiIcon.vue";

/**
 * One yes/no about a folder, as a small circle rather than a pill: a green check when the release is complete,
 * a warning when tracks are missing. Quiet enough to sit at the end of a line of text.
 */
defineProps<{
  present: boolean;
  /** What the circle means on its own, for a screen reader and a hover. */
  label: string;
}>();
</script>

<template>
  <span class="state" :data-tone="present ? 'ok' : 'warn'" role="img" :aria-label="label" :title="label">
    <UiIcon :name="present ? 'check' : 'alert'" size="sm" />
  </span>
</template>

<style scoped>
.state {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: var(--radius-pill);
}

.state[data-tone="ok"] {
  background-color: var(--color-ok-soft);
  color: var(--color-ok);
}

.state[data-tone="warn"] {
  background-color: var(--color-warn-soft);
  color: var(--color-warn);
}
</style>
