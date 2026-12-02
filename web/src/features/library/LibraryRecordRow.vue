<script setup lang="ts">
withDefaults(
  defineProps<{
    meta?: string;
    /** Maintenance: checkbox · optional cover · record · action (no state-dot column). */
    compact?: boolean;
  }>(),
  { compact: false },
);
</script>

<template>
  <div class="library-row" :data-compact="compact ? '' : undefined">
    <span v-if="$slots.pick" class="pick">
      <slot name="pick" />
    </span>
    <div v-if="$slots.cover" class="library-row-cover">
      <slot name="cover" />
    </div>
    <div class="rec">
      <span class="rec-title">
        <slot name="title" />
      </span>
      <span v-if="meta" class="rec-meta">{{ meta }}</span>
    </div>
    <span class="act">
      <slot />
    </span>
  </div>
</template>

<style scoped src="./library-record-row.css"></style>
