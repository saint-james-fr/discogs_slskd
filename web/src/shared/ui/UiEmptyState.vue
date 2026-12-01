<script setup lang="ts">
import type { IconName } from "./icons";
import UiIcon from "./UiIcon.vue";

defineProps<{
  title: string;
  body?: string;
  icon?: IconName;
}>();

defineSlots<{ default?: () => unknown }>();
</script>

<template>
  <div class="empty">
    <span v-if="icon" class="badge"><UiIcon :name="icon" size="lg" /></span>
    <h2 class="title">{{ title }}</h2>
    <p v-if="body" class="body">{{ body }}</p>
    <div v-if="$slots.default" class="action"><slot /></div>
  </div>
</template>

<style scoped>
.empty {
  --badge-size: 48px;

  display: grid;
  justify-items: center;
  gap: var(--space-md);
  padding: var(--space-3xl);
  text-align: center;
}

.badge {
  display: grid;
  place-items: center;
  width: var(--badge-size);
  height: var(--badge-size);
  border-radius: var(--radius-md);
  background-color: var(--color-panel-2);
  color: var(--color-fg-2);
}

.title {
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
}

.body {
  max-width: 40ch;
  margin: 0;
  color: var(--color-fg-2);
}

.action {
  margin-top: var(--space-xs);
}
</style>
