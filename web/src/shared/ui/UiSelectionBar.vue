<script setup lang="ts">
import UiButton from "@/shared/ui/UiButton.vue";

defineProps<{
  /** How many rows are selected. Hidden when 0. */
  count: number;
}>();

const emit = defineEmits<{
  clear: [];
}>();
</script>

<template>
  <div v-if="count > 0" class="selection-bar" role="toolbar" aria-label="Selection">
    <span class="count">{{ count }} selected</span>
    <span class="actions">
      <slot />
    </span>
    <UiButton variant="plain" size="sm" class="max-shell:min-h-(--size-tap)" @click="emit('clear')"
      >Clear</UiButton
    >
  </div>
</template>

<style scoped>
/* Centered in the main column (after the rail), not the whole window. */
.selection-bar {
  position: fixed;
  z-index: var(--z-dock);
  inset-inline: var(--size-rail) 0;

  /* Above the transfer strip, never through it. */
  inset-block-end: calc(var(--space-lg) + var(--size-control-sm));
  width: fit-content;
  margin-inline: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
  max-width: min(40rem, calc(100vw - var(--size-rail) - (var(--space-2xl) * 2)));
  padding: var(--space-sm) var(--space-md);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-vibrancy-bar);
  box-shadow: var(--shadow-sm);
  backdrop-filter: var(--blur-vibrancy);
}

/* Narrow: a full-width bar docked above the transfer strip, both clear of the safe area. */
@media (width < 56.25rem) {
  .selection-bar {
    inset-inline: var(--space-md);
    inset-block-end: calc(var(--size-tap) + var(--space-md) + env(safe-area-inset-bottom));
    width: auto;
    max-width: none;
    margin-inline: 0;
    padding: var(--space-sm) var(--space-md) calc(var(--space-sm) + env(safe-area-inset-bottom));
  }

  /* Adjacent verbs keep a finger's width of air between them. */
  .actions {
    gap: var(--space-md);
  }
}

.count {
  padding-inline: var(--space-xs);
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs);
}
</style>
