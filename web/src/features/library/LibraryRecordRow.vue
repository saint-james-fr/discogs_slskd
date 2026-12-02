<script setup lang="ts">
import type { PillTone } from "@/shared/ui/UiPill.vue";

defineProps<{
  meta?: string;
  stateHeadline: string;
  stateDetail?: string;
  stateTone?: PillTone;
}>();
</script>

<template>
  <div class="library-row">
    <div class="library-row-cover">
      <slot name="cover" />
    </div>
    <div class="rec">
      <span class="rec-title">
        <slot name="title" />
      </span>
      <span v-if="meta" class="rec-meta">{{ meta }}</span>
    </div>
    <span class="state">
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
