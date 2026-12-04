<script setup lang="ts" generic="T extends string">
import { useId } from "vue";

import type { IconName } from "./icons";
import { useSplitAttrs } from "./split-attrs";
import UiIcon from "./UiIcon.vue";
import UiVisuallyHidden from "./UiVisuallyHidden.vue";

export type SelectOption<V extends string> = {
  value: V;
  label: string;
};

const {
  size = "md",
  icon,
  active,
} = defineProps<{
  options: readonly SelectOption<T>[];
  label: string;
  /** Keeps the label for screen readers only, for a select whose first option already says what it is. */
  hideLabel?: boolean;
  /** A glyph on the closed control, for a select whose purpose is "sort" rather than "narrow" (sort). */
  icon?: IconName;
  size?: "sm" | "md";
  /** A filter that is narrowing the list: it stays visibly set apart from an untouched filter. */
  active?: boolean;
}>();

defineOptions({ inheritAttrs: false });

const model = defineModel<T>({ required: true });

const { root, control } = useSplitAttrs();
const id = useId();
</script>

<template>
  <div class="field" :data-size="size" :data-active="active ? 'true' : undefined" v-bind="root">
    <label :for="id" class="label" :data-hidden="hideLabel ? 'true' : undefined">
      <UiVisuallyHidden v-if="hideLabel">{{ label }}</UiVisuallyHidden>
      <template v-else>{{ label }}</template>
    </label>
    <div class="control">
      <UiIcon v-if="icon" class="leading" :name="icon" size="sm" />
      <select
        v-bind="control"
        :id="id"
        v-model="model"
        class="select"
        :data-icon="icon !== undefined ? 'true' : undefined"
      >
        <option v-for="option in options" :key="option.value" :value="option.value">
          {{ option.label }}
        </option>
      </select>
      <UiIcon class="chevron" name="chevron-down" size="sm" aria-hidden="true" />
    </div>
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
  min-width: 0;
}

.leading {
  position: absolute;
  inset-inline-start: var(--space-md);
  top: 50%;
  translate: 0 -50%;
  color: var(--color-fg-3);
  pointer-events: none;
}

.chevron {
  position: absolute;
  inset-inline-end: var(--space-md);
  top: 50%;
  translate: 0 -50%;
  color: var(--color-fg-3);
  pointer-events: none;
}

.select {
  inline-size: 100%;
  min-inline-size: 0;
  min-height: var(--size-control-md);
  padding-block: 0;

  /* The native arrow is the thing that overflows the rounded box; draw our own inside the padding instead. */
  appearance: none;
  padding-inline: var(--space-md) calc(var(--space-md) + var(--size-icon-sm) + var(--space-xs));
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
  color: var(--color-fg);
}

.select[data-icon] {
  padding-inline-start: calc(var(--space-md) + var(--size-icon-sm) + var(--space-sm));
}

.field[data-active] .select {
  border-color: var(--color-accent-line);
  background-color: var(--color-accent-soft);
  color: var(--color-on-accent-soft);
}

.field[data-active] .chevron,
.field[data-active] .leading {
  color: var(--color-on-accent-soft);
}

.field .select:focus-visible {
  border-color: var(--color-focus);
  outline: none;
  box-shadow: var(--shadow-focus);
}

.field[data-size="sm"] .select {
  min-height: var(--size-control-sm);
  font-size: var(--font-size-callout);
}

/* Phone widths: a native select is a full-height target, small variant included. */
@media (width < 56.25rem) {
  .select,
  .field[data-size="sm"] .select {
    min-height: var(--size-tap);
  }
}
</style>
