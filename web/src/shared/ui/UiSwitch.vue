<script setup lang="ts">
import { useSplitAttrs } from "./split-attrs";
import UiVisuallyHidden from "./UiVisuallyHidden.vue";

defineProps<{
  label: string;
  /** Keeps the label for screen readers when a surrounding settings row already shows it. */
  hideLabel?: boolean;
  disabled?: boolean;
  /** `lg` is the page-level master switch; `md` is the setting-row switch. */
  size?: "md" | "lg";
}>();

defineOptions({ inheritAttrs: false });

const model = defineModel<boolean>({ required: true });

const { root, control } = useSplitAttrs();
</script>

<template>
  <label
    class="switch"
    :data-size="size ?? 'md'"
    :data-disabled="disabled ? 'true' : undefined"
    v-bind="root"
  >
    <UiVisuallyHidden v-if="hideLabel">{{ label }}</UiVisuallyHidden>
    <span v-else>{{ label }}</span>
    <input
      v-bind="control"
      v-model="model"
      class="track"
      type="checkbox"
      role="switch"
      :disabled="disabled"
    />
  </label>
</template>

<style scoped>
.switch {
  --track-width: 26px;
  --track-height: 16px;
  --knob-inset: 2px;
  --knob-size: calc(var(--track-height) - 2 * var(--knob-inset));

  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
}

.switch[data-disabled] {
  color: var(--color-fg-3);
}

/* Touch: the row is the target, the switch keeps its small visual size. */
@media (width < 56.25rem) {
  .switch {
    min-height: var(--size-tap);
  }
}

.track {
  position: relative;
  flex-shrink: 0;
  width: var(--track-width);
  height: var(--track-height);
  margin: 0;
  border-radius: var(--radius-pill);
  background-color: var(--color-panel-3);
  box-shadow: var(--shadow-inset);
  appearance: none;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.track::before {
  position: absolute;
  inset-block-start: var(--knob-inset);
  inset-inline-start: var(--knob-inset);
  width: var(--knob-size);
  height: var(--knob-size);
  border-radius: var(--radius-pill);
  background-color: var(--color-knob);
  box-shadow: var(--shadow-sm);
  content: "";
  transition: inset-inline-start var(--duration-fast) var(--ease-out);
}

.track:checked {
  background-color: var(--color-accent);
}

/* The page-level master switch is deliberately the old large control; a setting row keeps the small one. */
.switch[data-size="lg"] {
  --track-width: 96px;
  --track-height: 54px;
  --knob-inset: 5px;
}

.track:checked::before {
  inset-inline-start: calc(var(--track-width) - var(--knob-size) - var(--knob-inset));
}

.track:disabled {
  opacity: var(--opacity-dimmed);
}

.switch[data-size="lg"] .track:checked {
  background-color: var(--color-accent-fill);
}
</style>
