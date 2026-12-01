<script setup lang="ts">
import type { IconName } from "./icons";
import UiIcon from "./UiIcon.vue";

const {
  variant = "default",
  size = "md",
  type = "button",
  busy,
} = defineProps<{
  variant?: "default" | "primary" | "danger" | "plain";
  size?: "sm" | "md";
  /** Work started by this button is running: the button stays focusable but ignores clicks. */
  busy?: boolean;
  disabled?: boolean;
  icon?: IconName;
  /** `submit` for a form's main action, so Enter in any of its fields sends it. */
  type?: "button" | "submit";
}>();

const emit = defineEmits<{ click: [event: MouseEvent] }>();

const onClick = (event: MouseEvent) => {
  if (busy) {
    // A busy submit button must not send its form a second time.
    event.preventDefault();
    return;
  }
  emit("click", event);
};
</script>

<template>
  <button
    :type="type"
    class="button"
    :data-variant="variant"
    :data-size="size"
    :disabled="disabled"
    :aria-disabled="busy ? 'true' : undefined"
    :data-busy="busy ? 'true' : undefined"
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
  border: var(--border-hairline) solid transparent;
  border-radius: var(--radius-sm);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  transition:
    scale var(--duration-press) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.button:disabled {
  opacity: var(--opacity-dimmed);
}

.button[data-busy] {
  cursor: progress;
}

.button:hover:enabled:not([data-busy]) {
  background-color: var(--color-panel-2);
}

.button:active:enabled:not([data-busy]) {
  scale: 0.97;
}

.button[data-size="sm"] {
  min-height: var(--size-control-sm);
  padding-inline: var(--size-control-pad-x);
  font-size: var(--font-size-callout);
}

.button[data-variant="primary"] {
  background-color: var(--color-accent-fill);
  color: var(--color-on-accent);
  font-weight: var(--font-weight-semibold);
}

.button[data-variant="primary"]:hover:enabled:not([data-busy]) {
  background-color: var(--color-accent-fill-hover);
}

.button[data-variant="danger"] {
  color: var(--color-bad);
}

.button[data-variant="plain"] {
  min-height: 0;
  padding-inline: 0;
  background-color: transparent;
  box-shadow: none;
  color: var(--color-link);
}

.button[data-variant="plain"]:hover:enabled:not([data-busy]) {
  background-color: transparent;
  text-decoration: underline;
}
</style>
