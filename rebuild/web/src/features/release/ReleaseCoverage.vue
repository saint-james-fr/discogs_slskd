<script setup lang="ts">
import { computed } from "vue";

import type { CandidateDto, PlanDto, ReleaseRow, TrackRow } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";

import { coverageSummary } from "./coverage-text";

const props = defineProps<{
  release: Pick<ReleaseRow, "hunting">;
  tracks: readonly TrackRow[];
  candidates: readonly CandidateDto[];
  plan: PlanDto;
}>();

const emit = defineEmits<{ open: [] }>();

const summary = computed(() => coverageSummary(props));
</script>

<template>
  <div class="coverage" :data-tone="summary.tone" role="group" aria-label="Sources and coverage">
    <p class="line" :title="summary.line">{{ summary.line }}</p>
    <UiButton size="sm" icon="list" @click="emit('open')">Sources · {{ candidates.length }}</UiButton>
  </div>
</template>

<style scoped>
/* One sentence and one door: the release's answer to "will I get it, and at what quality". */
.coverage {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding: var(--space-sm) var(--space-md);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-2);
}

.coverage[data-tone="warn"] {
  border-color: var(--color-warn-line);
  background-color: var(--color-warn-soft);
}

.line {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.coverage[data-tone="warn"] .line {
  color: var(--color-warn);
}
</style>
