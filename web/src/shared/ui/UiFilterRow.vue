<script setup lang="ts">
/**
 * The filter line, shared by every list page: the search field then the filters, on one row that scrolls sideways
 * when the window is too narrow rather than wrapping into a second line. Wrapping is what made a screenful of
 * filters read as a toolbar that changed height; one row always holds one height.
 */
defineProps<{
  /** Names the line for screen readers, e.g. "Collection filters". */
  label: string;
}>();
</script>

<template>
  <div class="filters" role="group" :aria-label="label">
    <slot />
  </div>
</template>

<style scoped>
.filters {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--space-sm);
  min-height: var(--size-control-sm);
  overflow-x: auto;
  scrollbar-width: none;
}

/* A control that is a chip group keeps its own width; everything else is allowed to shrink only at the search. */
.filters > * {
  flex: 0 0 auto;
}
</style>
