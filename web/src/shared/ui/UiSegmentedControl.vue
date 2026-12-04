<script setup lang="ts" generic="T extends string">
import { computed, type ComponentPublicInstance } from "vue";

import type { IconName } from "./icons";
import UiCount from "./UiCount.vue";
import UiIcon from "./UiIcon.vue";

export type Segment<V extends string> = {
  value: V;
  label: string;
  icon?: IconName;
  count?: number;
};

const { options, label } = defineProps<{
  options: readonly Segment<T>[];
  /** Names the group for screen readers, e.g. "Status filter". */
  label: string;
}>();

const model = defineModel<T>({ required: true });

const buttons: (HTMLButtonElement | undefined)[] = [];

const setButton = (index: number) => (element: Element | ComponentPublicInstance | null) => {
  buttons[index] = element instanceof HTMLButtonElement ? element : undefined;
};

/** The one segment Tab lands on: the selected one, or the first if the value matches none. */
const focusable = computed(() =>
  Math.max(
    0,
    options.findIndex((option) => option.value === model.value),
  ),
);

const select = (index: number) => {
  const option = options[index];
  if (option) {
    model.value = option.value;
    buttons[index]?.focus();
  }
};

const onKeydown = (event: KeyboardEvent, index: number) => {
  if (event.metaKey || event.altKey || event.ctrlKey) {
    return;
  }
  const last = options.length - 1;
  const target = {
    ArrowRight: index === last ? 0 : index + 1,
    ArrowDown: index === last ? 0 : index + 1,
    ArrowLeft: index === 0 ? last : index - 1,
    ArrowUp: index === 0 ? last : index - 1,
    Home: 0,
    End: last,
  }[event.key];
  if (target !== undefined) {
    event.preventDefault();
    select(target);
  }
};
</script>

<template>
  <div class="segmented" role="radiogroup" :aria-label="label">
    <button
      v-for="(option, index) in options"
      :ref="setButton(index)"
      :key="option.value"
      type="button"
      role="radio"
      class="segment"
      :aria-checked="option.value === model ? 'true' : 'false'"
      :tabindex="index === focusable ? 0 : -1"
      @click="select(index)"
      @keydown="onKeydown($event, index)"
    >
      <UiIcon v-if="option.icon" :name="option.icon" size="sm" />
      {{ option.label }}
      <UiCount v-if="option.count !== undefined" :value="option.count" />
    </button>
  </div>
</template>

<style scoped>
.segmented {
  display: inline-flex;
  gap: var(--space-2xs);
  padding: var(--space-2xs);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-2);
  box-shadow: var(--shadow-inset);
}

.segment {
  display: inline-flex;
  align-items: center;
  gap: var(--space-sm);
  min-height: calc(var(--size-control-sm) - 2 * var(--space-2xs));
  padding-block: 0;
  padding-inline: var(--size-control-pad-x);
  border: 0;
  border-radius: var(--radius-xs);
  background-color: transparent;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  transition: background-color var(--duration-fast) var(--ease-out);
}

.segment:hover:not([aria-checked="true"]) {
  background-color: var(--color-hover);
}

.segment[aria-checked="true"] {
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
  color: var(--color-fg);
  font-weight: var(--font-weight-medium);
}

@media (width < 56.25rem) {
  .segment {
    min-height: calc(var(--size-tap) - 2 * var(--space-2xs));
    padding-inline: var(--space-lg);
  }
}
</style>
