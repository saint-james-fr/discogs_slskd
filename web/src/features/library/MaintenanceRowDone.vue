<script setup lang="ts">
import UiIcon from "@/shared/ui/UiIcon.vue";

defineProps<{
  done: boolean;
}>();
</script>

<template>
  <span v-if="done" class="done" role="status" aria-label="Done">
    <UiIcon name="check" size="sm" />
  </span>
  <slot v-else />
</template>

<style scoped>
.done {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--size-control-sm);
  min-height: var(--size-control-sm);
  color: var(--color-ok);
}
</style>
