<script setup lang="ts">
import type { PillTone } from "@/shared/ui/UiPill.vue";

withDefaults(
  defineProps<{
    meta?: string;
    /** Maintenance lanes: pick · optional cover · record · action (no state column). */
    compact?: boolean;
    stateHeadline?: string;
    stateDetail?: string;
    stateTone?: PillTone;
  }>(),
  { compact: false },
);
</script>

<template>
  <div class="library-row" :data-compact="compact ? '' : undefined">
    <span v-if="$slots.pick" class="pick">
      <slot name="pick" />
    </span>
    <div v-if="$slots.cover || !compact" class="library-row-cover">
      <slot name="cover" />
    </div>
    <div class="rec">
      <span class="rec-title">
        <slot name="title" />
      </span>
      <span v-if="meta" class="rec-meta">{{ meta }}</span>
    </div>
    <span v-if="!compact && stateHeadline !== undefined" class="state">
      <span class="state-line" :data-tone="stateTone ?? 'neutral'">
        <span class="dot" aria-hidden="true" />
        {{ stateHeadline }}
      </span>
      <span v-if="stateDetail" class="state-detail">{{ stateDetail }}</span>
    </span>
    <span class="act">
      <slot />
    </span>
  </div>
</template>

<style scoped src="./library-record-row.css"></style>
