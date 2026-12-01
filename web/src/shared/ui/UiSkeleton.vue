<script setup lang="ts">
const { lines = 3, shape = "text" } = defineProps<{
  lines?: number;
  /** `text` for paragraphs, `row` for list rows at `--size-row`. */
  shape?: "text" | "row";
}>();
</script>

<template>
  <div class="skeleton" :data-shape="shape" aria-hidden="true">
    <span v-for="line in lines" :key="line" class="line" />
  </div>
</template>

<style scoped>
.skeleton {
  display: grid;
  gap: var(--space-md);
}

.line {
  height: var(--line-height-body);
  border-radius: var(--radius-xs);
  background-color: var(--color-panel-3);
  animation-name: skeleton-pulse;
  animation-duration: var(--duration-pulse);
  animation-timing-function: var(--ease-in-out);
  animation-iteration-count: infinite;
  animation-direction: alternate;
}

.skeleton[data-shape="row"] {
  gap: var(--space-2xs);
}

.skeleton[data-shape="row"] .line {
  height: var(--size-row);
  border-radius: var(--radius-sm);
}

.skeleton[data-shape="text"] .line:last-child:not(:first-child) {
  width: 60%;
}

@keyframes skeleton-pulse {
  to {
    opacity: var(--opacity-dimmed);
  }
}
</style>
