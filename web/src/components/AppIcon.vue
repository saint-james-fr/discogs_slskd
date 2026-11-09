<script setup lang="ts">
import { ICON_PATHS, type IconName } from "../icons.ts";

defineProps<{
  name: IconName;
}>();
</script>

<template>
  <svg class="app-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path v-for="(d, index) in ICON_PATHS[name]" :key="index" :d="d" />
  </svg>
</template>

<style scoped>
/* Sized in em so an icon matches the text it sits next to. */
.app-icon {
  width: 1em;
  height: 1em;
  flex-shrink: 0;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
