<script setup lang="ts">
/**
 * The counted tab row every list page starts with: one link per list, each with the number it would show, the open one
 * marked. Lanes, transfer states and statuses are all this shape, so they are all this primitive — a page should not
 * grow its own tabs, which is how two screens ended up counting in two different places.
 */
import { RouterLink, type RouteLocationRaw } from "vue-router";

export type TabItem = {
  key: string;
  label: string;
  to: RouteLocationRaw;
  count: number;
  /** The tab is a status with nothing to show: it stays in place so the row does not shift, but cannot be picked. */
  disabled?: boolean;
};

defineProps<{
  tabs: readonly TabItem[];
  /** The tab the address is on; `null` while the page has not decided yet. */
  current: string | null;
  label: string;
}>();
</script>

<template>
  <nav class="tabs" :aria-label="label">
    <RouterLink
      v-for="tab in tabs"
      :key="tab.key"
      class="tab"
      :to="tab.to"
      :aria-current="current === tab.key ? 'page' : undefined"
      :aria-disabled="tab.disabled ? 'true' : undefined"
      :tabindex="tab.disabled ? -1 : undefined"
    >
      <span class="label">{{ tab.label }}</span>
      <span class="count">{{ tab.count }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.tabs {
  display: flex;
  flex-wrap: nowrap;
  gap: var(--space-xs);
  overflow-x: auto;
  scrollbar-width: none;
}

.tab {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--space-xs);
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-sm);
  color: var(--color-fg-2);
  text-decoration: none;
}

.tab:hover {
  background: var(--color-hover);
}

.tab[aria-current="page"] {
  background: var(--color-selected);
  color: var(--color-fg);
  font-weight: var(--font-weight-medium);
}

/* Nothing to show: it keeps its place, quiet, so a row of counts does not jump about as releases move. */
.tab[aria-disabled="true"] {
  color: var(--color-fg-3);
  pointer-events: none;
}

.count {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  font-variant-numeric: tabular-nums;
}
</style>
