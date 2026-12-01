<script setup lang="ts">
defineProps<{
  /** As shown, in macOS notation: `⌘K`, `⇧⌘F`. */
  keys: string;
}>();
</script>

<template>
  <kbd class="kbd">{{ keys }}</kbd>
</template>

<style scoped>
.kbd {
  display: inline-block;
  padding-inline: var(--space-xs);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-xs);
  color: var(--color-fg-3);
  font-family: var(--font-sans);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
  white-space: nowrap;
}
</style>
