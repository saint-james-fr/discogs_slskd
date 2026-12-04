<script setup lang="ts">
import { useId } from "vue";

import type { IconName } from "./icons";
import { useSplitAttrs } from "./split-attrs";
import UiIcon from "./UiIcon.vue";
import UiVisuallyHidden from "./UiVisuallyHidden.vue";

const {
  type = "text",
  size = "md",
  error,
  icon,
} = defineProps<{
  label: string;
  /** Keeps the label for screen readers but doesn't show it, for a field whose purpose is obvious (search). */
  hideLabel?: boolean;
  type?: "text" | "search" | "password" | "time";
  /** A leading glyph that says what the field is for. Defaults to the magnifier on a search field. */
  icon?: IconName;
  size?: "sm" | "md";
  placeholder?: string | undefined;
  error?: string | undefined;
}>();

defineOptions({ inheritAttrs: false });

const model = defineModel<string>({ required: true });

const { root, control } = useSplitAttrs();
const id = useId();
const errorId = `${id}-error`;
</script>

<template>
  <div class="field" :data-size="size" v-bind="root">
    <label :for="id" class="label" :data-hidden="hideLabel ? 'true' : undefined">
      <UiVisuallyHidden v-if="hideLabel">{{ label }}</UiVisuallyHidden>
      <template v-else>{{ label }}</template>
    </label>
    <div class="control">
      <UiIcon
        v-if="icon !== undefined || type === 'search'"
        class="leading"
        :name="icon ?? 'search'"
        size="sm"
      />
      <input
        v-bind="control"
        :id="id"
        v-model="model"
        class="input"
        :data-leading="icon !== undefined || type === 'search' ? 'true' : undefined"
        :type="type"
        :placeholder="placeholder"
        :aria-invalid="error ? 'true' : undefined"
        :aria-describedby="error ? errorId : undefined"
      />
    </div>
    <p v-if="error" :id="errorId" class="error">{{ error }}</p>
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

.control {
  position: relative;
  display: grid;
  align-items: center;
}

.leading {
  position: absolute;
  inset-inline-start: var(--space-md);
  color: var(--color-fg-3);
  pointer-events: none;
}

.input {
  min-height: var(--size-control-md);
  padding-block: 0;
  padding-inline: var(--space-md);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-inset);
  appearance: none;
}

.input::placeholder {
  color: var(--color-placeholder);
}

.input:focus-visible {
  border-color: var(--color-focus);
  outline: none;
  box-shadow: var(--shadow-focus);
}

.input[data-leading] {
  padding-inline-start: calc(var(--space-md) + var(--size-icon-sm) + var(--space-sm));
}

.input[aria-invalid="true"] {
  border-color: var(--color-bad);
}

.input[aria-invalid="true"]:focus-visible {
  box-shadow: var(--shadow-invalid-focus);
}

.field[data-size="sm"] .input {
  min-height: var(--size-control-sm);
  font-size: var(--font-size-callout);
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}

/* Phone widths: a field is at least a finger tall, small variant included. */
@media (width < 56.25rem) {
  .input,
  .field[data-size="sm"] .input {
    min-height: var(--size-tap);
  }
}
</style>
