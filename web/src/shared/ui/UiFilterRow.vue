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

/* Narrow: the row wraps instead of scrolling sideways, and the search takes the full first line. Touch scrolling a
   toolbar hides half the filters behind a gesture nobody can see. */
@media (width < 56.25rem) {
  .filters {
    flex-wrap: wrap;
    overflow-x: visible;
    row-gap: var(--space-sm);
  }

  .filters > * {
    min-width: 0;
  }

  /* Real facet names are long: fields share the line evenly instead of one wide option wrapping the rest. The select
     clips a long chosen value, which is the same thing it does on desktop when the window is narrow. */
  .filters > :deep(div:not(:first-child)) {
    flex: 1 1 0;
  }

  .filters > :first-child {
    flex: 1 1 100%;
  }
}
</style>
