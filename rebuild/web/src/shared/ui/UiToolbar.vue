<script setup lang="ts">
defineProps<{
  /** Names the group for screen readers, e.g. "Library filters". */
  label: string;
}>();

defineSlots<{
  default?: () => unknown;
  /** Pushed to the trailing edge: sort, density, bulk actions. */
  end?: () => unknown;
}>();
</script>

<template>
  <div class="toolbar" role="group" :aria-label="label">
    <slot />
    <div v-if="$slots.end" class="end"><slot name="end" /></div>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-md);
}

.end {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  margin-inline-start: auto;
}
</style>
