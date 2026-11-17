<script setup lang="ts">
defineProps<{ title: string }>();

defineSlots<{
  /** Next to the title: what the page is doing right now. */
  status?: () => unknown;
  actions?: () => unknown;
}>();
</script>

<template>
  <!-- The header doubles as the window's drag zone, as in native macOS title bars. -->
  <header class="page-header" data-tauri-drag-region>
    <h1 class="title" data-tauri-drag-region>{{ title }}</h1>
    <div v-if="$slots.status" class="status"><slot name="status" /></div>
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

.title {
  margin: 0;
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
