<script setup lang="ts">
import type { IconName } from "../icons.ts";
import AppIcon from "./AppIcon.vue";

defineProps<{
  icon: IconName;
  label: string;
  count?: number;
  active?: boolean;
}>();
</script>

<template>
  <section class="rail-branch open" :class="{ active }">
    <div class="rail-branch-head">
      <span class="rail-leading" aria-hidden="true">
        <AppIcon :name="icon" class="rail-icon" />
      </span>
      <span class="rail-label">{{ label }}</span>
      <span v-if="count !== undefined" class="count">{{
        count.toLocaleString()
      }}</span>
    </div>
    <nav class="menu-subnav" :aria-label="`${label} destinations`">
      <slot />
    </nav>
  </section>
</template>
