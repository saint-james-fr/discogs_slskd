<script setup lang="ts">
import { useId } from "vue";

import UiIcon from "./UiIcon.vue";

const {
  type = "text",
  size = "md",
  error,
} = defineProps<{
  label: string;
  /** Keeps the label for screen readers but doesn't show it, for a field whose purpose is obvious (search). */
  hideLabel?: boolean;
  type?: "text" | "search" | "password";
  size?: "sm" | "md";
  placeholder?: string;
  error?: string;
}>();

const model = defineModel<string>({ required: true });

const id = useId();
const errorId = `${id}-error`;
</script>

<template>
  <div class="field" :data-size="size">
    <label :for="id" class="label" :data-hidden="hideLabel ? 'true' : undefined">{{ label }}</label>
    <div class="control">
      <UiIcon v-if="type === 'search'" class="leading" name="search" size="sm" />
      <input
        :id="id"
        v-model="model"
        class="input"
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
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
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
  border: 0.5px solid var(--color-hairline-strong);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-inset);
  color: var(--color-fg);
  font: inherit;
}

.input::placeholder {
  color: var(--color-placeholder);
}

.input:focus-visible {
  border-color: var(--color-focus);
  outline: none;
  box-shadow: var(--shadow-focus);
}

.input[type="search"] {
  padding-inline-start: calc(var(--space-md) + var(--size-icon-sm) + var(--space-sm));
}

.input[aria-invalid="true"] {
  border-color: var(--color-bad);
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
</style>
