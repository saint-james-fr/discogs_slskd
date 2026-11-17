<script setup lang="ts">
defineProps<{
  label: string;
  /** Keeps the label for screen readers but doesn't show it, when the row around it already says it. */
  hideLabel?: boolean;
  disabled?: boolean;
}>();

const model = defineModel<boolean>({ required: true });
</script>

<template>
  <label class="checkbox" :data-disabled="disabled ? 'true' : undefined">
    <input v-model="model" class="box" type="checkbox" :disabled="disabled" />
    <span class="label" :data-hidden="hideLabel ? 'true' : undefined">{{ label }}</span>
  </label>
</template>

<style scoped>
.checkbox {
  display: inline-flex;
  align-items: center;
  gap: var(--space-sm);
}

.checkbox[data-disabled] {
  color: var(--color-fg-3);
}

.box {
  width: var(--size-icon-md);
  height: var(--size-icon-md);
  margin: 0;
  accent-color: var(--color-accent);
}

.label[data-hidden] {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
