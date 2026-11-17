<script setup lang="ts">
import LibraryList from "@/features/library/LibraryList.vue";
</script>

<template>
  <main class="shell">
    <LibraryList />
  </main>
</template>

<style scoped>
.shell {
  color: var(--color-text);
  padding: var(--space-4);
}
</style>
