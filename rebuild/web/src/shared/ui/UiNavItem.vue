<script setup lang="ts">
import type { IconName } from "./icons";
import UiCount from "./UiCount.vue";
import UiIcon from "./UiIcon.vue";
import UiKbd from "./UiKbd.vue";

/** A rail destination. With Vue Router, wrap it in `<RouterLink custom v-slot="{ href, navigate, isActive }">`. */
defineProps<{
  label: string;
  icon: IconName;
  href: string;
  current?: boolean;
  count?: number;
  countTone?: "neutral" | "accent" | "ok";
  /** In `aria-keyshortcuts` notation (`Meta+1`); `shortcutLabel` is how it's shown (`⌘1`). */
  shortcut?: string;
  shortcutLabel?: string;
}>();
</script>

<template>
  <a class="nav-item" :href="href" :aria-current="current ? 'page' : undefined" :aria-keyshortcuts="shortcut">
    <span class="glyph"><UiIcon :name="icon" /></span>
    <span class="label">{{ label }}</span>
    <UiCount
      v-if="count !== undefined"
      :value="count"
      :tone="countTone ?? (current ? 'accent' : 'neutral')"
    />
    <UiKbd v-if="shortcutLabel" class="shortcut" :keys="shortcutLabel" aria-hidden="true" />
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

.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.glyph {
  display: inline-flex;
  color: var(--color-accent);
}
</style>
