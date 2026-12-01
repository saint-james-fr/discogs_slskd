<script setup lang="ts">
import { ICON_PATHS, type IconName } from "./icons";

const { size = "md", label } = defineProps<{
  name: IconName;
  size?: "sm" | "md" | "lg";
  /** Only for an icon that carries meaning on its own; most icons sit next to text and stay hidden. */
  label?: string;
}>();
</script>

<template>
  <svg
    class="icon"
    :data-size="size"
    viewBox="0 0 24 24"
    focusable="false"
    :role="label ? 'img' : undefined"
    :aria-label="label"
    :aria-hidden="label ? undefined : 'true'"
  >
    <path v-for="(d, index) in ICON_PATHS[name]" :key="index" :d="d" />
  </svg>
</template>

<style scoped>
.icon {
  flex-shrink: 0;
  fill: none;
  stroke: currentcolor;
  stroke-width: var(--stroke-icon);
  stroke-linecap: round;
  stroke-linejoin: round;
}

.icon[data-size="sm"] {
  width: var(--size-icon-sm);
  height: var(--size-icon-sm);
}

.icon[data-size="md"] {
  width: var(--size-icon-md);
  height: var(--size-icon-md);
}

.icon[data-size="lg"] {
  width: var(--size-icon-lg);
  height: var(--size-icon-lg);
}
</style>
