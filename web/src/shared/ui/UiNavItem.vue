<script setup lang="ts">
import type { IconName } from "./icons";
import UiCount, { type CountTone } from "./UiCount.vue";
import UiIcon from "./UiIcon.vue";

/** A rail destination. With Vue Router, wrap it in `<RouterLink custom v-slot="{ href, navigate, isActive }">`. */
defineProps<{
  label: string;
  icon: IconName;
  href: string;
  current?: boolean;
  count?: number;
  countTone?: CountTone;
}>();
</script>

<template>
  <a class="nav-item" :href="href" :aria-current="current ? 'page' : undefined">
    <span class="glyph"><UiIcon :name="icon" /></span>
    <span class="label">{{ label }}</span>
    <UiCount
      v-if="count !== undefined"
      :value="count"
      :tone="countTone ?? (current ? 'accent' : 'neutral')"
    />
  </a>
</template>

<style scoped>
.nav-item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-height: var(--size-control-md);
  padding-inline: var(--space-md);
  border-radius: var(--radius-sm);
  color: var(--color-fg);
  text-decoration: none;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.nav-item:hover {
  background-color: var(--color-hover);
}

.nav-item[aria-current="page"] {
  background-color: var(--color-selected);
  font-weight: var(--font-weight-medium);
}

.glyph {
  display: inline-flex;
  color: var(--color-accent);
}

.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (width < 56.25rem) {
  .nav-item {
    min-height: var(--size-tap);
    padding-inline: var(--space-md);
  }
}
</style>
