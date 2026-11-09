<script setup lang="ts">
import type { IconName } from "../icons.ts";
import AppIcon from "./AppIcon.vue";

defineProps<{
  open: boolean;
  icon: IconName;
  label: string;
  count?: number;
  live?: boolean;
  shortcut?: string;
  active?: boolean;
}>();

const emit = defineEmits<{
  toggle: [];
}>();
</script>

<template>
  <section class="rail-branch" :class="{ open, active }">
    <button
      type="button"
      class="rail-parent"
      :aria-expanded="open"
      @click="emit('toggle')"
    >
      <AppIcon name="chevron-right" class="rail-chevron" aria-hidden="true" />
      <AppIcon :name="icon" />
      <span class="rail-label">{{ label }}</span>
      <span v-if="count !== undefined" class="count" :class="{ live: live && count > 0 }">{{ count.toLocaleString() }}</span>
      <span v-if="shortcut" class="rail-kbd" aria-hidden="true">{{ shortcut }}</span>
    </button>
    <nav v-show="open" class="menu-subnav">
      <slot />
    </nav>
  </section>
</template>
