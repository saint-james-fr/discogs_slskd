<script setup lang="ts">
defineProps<{
  label: string;
  disabled?: boolean;
}>();

const model = defineModel<boolean>({ required: true });
</script>

<template>
  <label class="switch" :data-disabled="disabled ? 'true' : undefined">
    <span class="label">{{ label }}</span>
    <input v-model="model" class="track" type="checkbox" role="switch" :disabled="disabled" />
  </label>
</template>

<style scoped>
.switch {
  --track-width: 26px;
  --track-height: 16px;
  --knob-inset: 2px;

  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
}

.switch[data-disabled] {
  color: var(--color-fg-3);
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
  width: calc(var(--track-height) - 2 * var(--knob-inset));
  height: calc(var(--track-height) - 2 * var(--knob-inset));
  border-radius: var(--radius-pill);
  background-color: var(--color-on-accent);
  box-shadow: var(--shadow-sm);
  content: "";
  transition: transform var(--duration-fast) var(--ease-out);
}

.track:checked {
  background-color: var(--color-accent);
}

.track:checked::before {
  transform: translateX(calc(var(--track-width) - var(--track-height)));
}

.track:disabled {
  opacity: 0.5;
}
</style>
