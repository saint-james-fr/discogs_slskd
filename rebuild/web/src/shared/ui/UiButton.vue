<script setup lang="ts">
import type { IconName } from "./icons";
import UiIcon from "./UiIcon.vue";

const {
  variant = "default",
  size = "md",
  busy,
  icon,
} = defineProps<{
  variant?: "default" | "primary" | "danger" | "plain";
  size?: "sm" | "md";
  /** Work started by this button is running: the button stays focusable but ignores clicks. */
  busy?: boolean;
  disabled?: boolean;
  icon?: IconName;
}>();

const emit = defineEmits<{ click: [event: MouseEvent] }>();

const onClick = (event: MouseEvent) => {
  if (!busy) {
    emit("click", event);
  }
};
</script>

<template>
  <button
    type="button"
    class="button"
    :data-variant="variant"
    :data-size="size"
    :disabled="disabled"
    :aria-busy="busy ? 'true' : undefined"
    @click="onClick"
  >
    <UiIcon v-if="icon" :name="icon" :size="size === 'sm' ? 'sm' : 'md'" />
    <slot />
  </button>
</template>

<style scoped>
.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-sm);
  min-height: var(--size-control-md);
  padding-block: 0;
  padding-inline: var(--space-lg);
  border: 0.5px solid var(--color-hairline-strong);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
  color: var(--color-fg);
  font: inherit;
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  cursor: default;
  transition:
    transform var(--duration-press) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.button:disabled {
  opacity: 0.5;
}

.button:hover:not(:disabled, [aria-busy]) {
  background-color: var(--color-panel-2);
}

.button:active:not(:disabled, [aria-busy]) {
  transform: scale(0.97);
}

.button[aria-busy] {
  cursor: progress;
  opacity: 0.7;
}

.button[data-size="sm"] {
  min-height: var(--size-control-sm);
  padding-inline: var(--size-control-pad-x);
  font-size: var(--font-size-callout);
}

.button[data-variant="primary"] {
  border-color: transparent;
  background-color: var(--color-accent-fill);
  color: var(--color-on-accent);
  font-weight: var(--font-weight-semibold);
}

.button[data-variant="primary"]:hover:not(:disabled, [aria-busy]) {
  background-color: var(--color-accent);
}

.button[data-variant="danger"] {
  color: var(--color-bad);
}

.button[data-variant="plain"] {
  min-height: 0;
  padding-inline: 0;
  border-color: transparent;
  background-color: transparent;
  box-shadow: none;
  color: var(--color-link);
}

.button[data-variant="plain"]:hover:not(:disabled, [aria-busy]) {
  background-color: transparent;
  text-decoration: underline;
}
</style>
