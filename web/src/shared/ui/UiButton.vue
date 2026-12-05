<script setup lang="ts">
import { computed } from "vue";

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

/**
 * The look is chosen from the props, not painted by the caller. Tailwind classes come from the design theme in
 * `tokens.css`, so a variant is the only way to a different button: no feature-local colour, radius or shadow.
 */
const variantClass = computed(() => {
  switch (variant) {
    case "default":
      return "bg-panel text-fg shadow-sm hover:bg-panel-2";
    case "primary":
      return "bg-accent-fill font-semibold text-on-accent shadow-sm hover:bg-accent-fill-hover";
    case "danger":
      return "bg-panel text-bad shadow-sm hover:bg-panel-2";
    case "plain":
      return "min-h-0 bg-transparent px-0 text-link shadow-none hover:bg-transparent hover:underline";
    default: {
      const unhandled: never = variant;
      return unhandled;
    }
  }
});

const sizeClass = computed(() => {
  if (variant === "plain") {
    // Plain takes its height from its text; only the small type step still applies.
    return size === "sm" ? "text-callout" : "";
  }
  return size === "sm"
    ? "min-h-(--size-control-sm) px-(--size-control-pad-x) text-callout"
    : "min-h-(--size-control-md) px-lg";
});

const classes = computed(() => [
  "button inline-flex items-center justify-center gap-sm whitespace-nowrap rounded-sm border-[length:var(--border-hairline)] border-transparent font-medium transition-[scale,background-color] duration-(--duration-fast) ease-out active:scale-(--scale-press) disabled:opacity-(--opacity-dimmed) data-[busy]:cursor-progress",
  // A phone has no cursor: every real button becomes a 44px target, while a plain text link stays a link.
  variant === "plain" ? "" : "max-shell:min-h-(--size-tap)",
  variantClass.value,
  sizeClass.value,
]);
</script>

<template>
  <button
    :type="type"
    :class="classes"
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
