<script setup lang="ts">
import type { SortKey } from "../../../src/releases/list-releases.ts";
import type { SortOption } from "../list-sort.ts";

defineProps<{
  sort: SortKey;
  options: SortOption[];
}>();

const emit = defineEmits<{
  pick: [sort: SortKey];
}>();
</script>

<template>
  <label class="sort-field">
    <span class="muted">Sort</span>
    <select
      :value="sort"
      aria-label="Sort releases"
      @change="emit('pick', ($event.target as HTMLSelectElement).value as SortKey)"
    >
      <option v-for="option in options" :key="option.value" :value="option.value">{{ option.label }}</option>
    </select>
  </label>
</template>
