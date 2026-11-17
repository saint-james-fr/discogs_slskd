<script setup lang="ts">
defineProps<{
  title: string;
  /** Lets the page name its region after the title (`aria-labelledby`). The title takes focus (not Tab) when a
   * route opens the page, so screen readers announce where they are. */
  titleId?: string;
}>();

defineSlots<{
  /** Next to the title: what the page is doing right now. */
  status?: () => unknown;
  actions?: () => unknown;
}>();
</script>

<template>
  <header class="page-header" data-tauri-drag-region>
    <h1 :id="titleId" tabindex="-1" data-tauri-drag-region>{{ title }}</h1>
    <div v-if="$slots.status" class="status" data-tauri-drag-region><slot name="status" /></div>
    <div v-if="$slots.actions" class="actions"><slot name="actions" /></div>
  </header>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: center;
  gap: var(--space-lg);
  min-height: var(--size-drag-zone);
}

.status {
  color: var(--color-fg-2);
}

.actions {
  display: flex;
  gap: var(--space-md);
  margin-inline-start: auto;
}
</style>
