<script setup lang="ts" generic="T extends string">
import { useId } from "vue";

import { useSplitAttrs } from "./split-attrs";
import UiVisuallyHidden from "./UiVisuallyHidden.vue";

export type SelectOption<V extends string> = {
  value: V;
  label: string;
};

const { size = "md" } = defineProps<{
  options: readonly SelectOption<T>[];
  label: string;
  /** Keeps the label for screen readers only, for a select whose first option already says what it is. */
  hideLabel?: boolean;
  size?: "sm" | "md";
}>();

defineOptions({ inheritAttrs: false });

const model = defineModel<T>({ required: true });

const { root, control } = useSplitAttrs();
const id = useId();
</script>

<template>
  <div class="field" :data-size="size" v-bind="root">
    <label :for="id" class="label" :data-hidden="hideLabel ? 'true' : undefined">
      <UiVisuallyHidden v-if="hideLabel">{{ label }}</UiVisuallyHidden>
      <template v-else>{{ label }}</template>
    </label>
    <select v-bind="control" :id="id" v-model="model" class="select">
      <option v-for="option in options" :key="option.value" :value="option.value">{{ option.label }}</option>
    </select>
  </div>
</template>

<style scoped>
.field {
  display: grid;
  gap: var(--space-xs);
}

.label {
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
}

.label[data-hidden] {
  display: contents;
}

.select {
  min-height: var(--size-control-md);
  padding-block: 0;
  padding-inline: var(--space-md);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
  color: var(--color-fg);
}

.select:focus-visible {
  border-color: var(--color-focus);
  outline: none;
  box-shadow: var(--shadow-focus);
}

.field[data-size="sm"] .select {
  min-height: var(--size-control-sm);
  font-size: var(--font-size-callout);
}
</style>
