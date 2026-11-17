<script setup lang="ts">
import { useSplitAttrs } from "./split-attrs";
import UiVisuallyHidden from "./UiVisuallyHidden.vue";

defineProps<{
  label: string;
  /** Keeps the label for screen readers but doesn't show it, when the row around it already says it. */
  hideLabel?: boolean;
  disabled?: boolean;
}>();

defineOptions({ inheritAttrs: false });

const model = defineModel<boolean>({ required: true });

const { root, control } = useSplitAttrs();
</script>

<template>
  <label class="checkbox" :data-disabled="disabled ? 'true' : undefined" v-bind="root">
    <input v-bind="control" v-model="model" class="box" type="checkbox" :disabled="disabled" />
    <UiVisuallyHidden v-if="hideLabel">{{ label }}</UiVisuallyHidden>
    <span v-else>{{ label }}</span>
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
</style>
