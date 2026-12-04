<script setup lang="ts">
import type { IconName } from "./icons";
import UiIcon from "./UiIcon.vue";

const { variant = "plain", size = "md" } = defineProps<{
  icon: IconName;
  /** The accessible name. Required: the icon alone says nothing to a screen reader. */
  label: string;
  variant?: "default" | "danger" | "plain";
  size?: "sm" | "md";
  disabled?: boolean;
}>();

const emit = defineEmits<{ click: [event: MouseEvent] }>();
</script>

<template>
  <button
    type="button"
    class="icon-button"
    :data-variant="variant"
    :data-size="size"
    :disabled="disabled"
    :aria-label="label"
    :title="label"
    @click="emit('click', $event)"
  >
    <UiIcon :name="icon" :size="size === 'sm' ? 'md' : 'lg'" />
  </button>
</template>

<style scoped>
.icon-button {
  display: inline-grid;
  place-items: center;
  width: var(--size-control-md);
  height: var(--size-control-md);
  padding: 0;
  border: var(--border-hairline) solid transparent;
  border-radius: var(--radius-sm);
  background-color: transparent;
  color: var(--color-fg-2);
  transition:
    scale var(--duration-press) var(--ease-out),
    rotate var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.icon-button:disabled {
  opacity: var(--opacity-dimmed);
}

.icon-button:hover:enabled {
  background-color: var(--color-hover);
  color: var(--color-fg);
}

.icon-button:active:enabled {
  background-color: var(--color-pressed);
  scale: 0.97;
}

.icon-button[data-size="sm"] {
  width: var(--size-control-sm);
  height: var(--size-control-sm);
}

.icon-button[data-variant="default"] {
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
}

.icon-button[data-variant="danger"] {
  color: var(--color-bad);
}

/* A finger, not a cursor: square 44px targets at phone widths. */
@media (width < 56.25rem) {
  .icon-button,
  .icon-button[data-size="sm"] {
    width: var(--size-tap);
    height: var(--size-tap);
  }
}
</style>
