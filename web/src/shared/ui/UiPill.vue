<script setup lang="ts">
import type { IconName } from "./icons";
import UiIcon from "./UiIcon.vue";

export type PillTone = "neutral" | "accent" | "ok" | "warn" | "bad" | "info";

const { tone = "neutral", icon } = defineProps<{
  tone?: PillTone;
  icon?: IconName;
}>();
</script>

<template>
  <span class="pill" :data-tone="tone">
    <UiIcon v-if="icon" :name="icon" size="sm" />
    <slot />
  </span>
</template>

<style scoped>
.pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  padding-block: var(--space-2xs);
  padding-inline: var(--space-md);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-pill);
  background-color: var(--color-panel-2);
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-callout);
  white-space: nowrap;
}

.pill[data-tone="accent"] {
  border-color: var(--color-accent-line);
  background-color: var(--color-accent-soft);
  color: var(--color-on-accent-soft);
}

.pill[data-tone="ok"] {
  border-color: var(--color-ok-line);
  background-color: var(--color-ok-soft);
  color: var(--color-ok);
}

.pill[data-tone="warn"] {
  border-color: var(--color-warn-line);
  background-color: var(--color-warn-soft);
  color: var(--color-warn);
}

.pill[data-tone="bad"] {
  border-color: var(--color-bad-line);
  background-color: var(--color-bad-soft);
  color: var(--color-bad);
}

.pill[data-tone="info"] {
  border-color: var(--color-info-line);
  background-color: var(--color-info-soft);
  color: var(--color-info);
}
</style>
