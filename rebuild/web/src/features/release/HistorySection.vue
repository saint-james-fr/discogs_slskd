<script setup lang="ts">
import type { JobFailureDto, TimelineRowDto } from "@/shared/ipc";

import ReleaseFailures from "./ReleaseFailures.vue";

const { timeline, failures } = defineProps<{
  timeline: readonly TimelineRowDto[];
  failures: readonly JobFailureDto[];
}>();

/** A timeline instant as a short local date and time; the page never prints raw milliseconds. */
const when = (at: number | null) =>
  at === null
    ? "—"
    : new Date(at).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
</script>

<template>
  <details class="history">
    <summary>
      History <span class="count">{{ timeline.length + failures.length }}</span>
    </summary>
    <ReleaseFailures v-if="failures.length > 0" :failures="failures" />
    <ol v-if="timeline.length > 0" class="timeline" aria-label="History">
      <li v-for="(row, index) in timeline" :key="`${String(row.at)}-${String(index)}`">
        <time class="at">{{ when(row.at) }}</time>
        <span class="what">
          <template v-if="row.kind === 'compacted'"> {{ row.attempts }} attempts · {{ row.line }} </template>
          <template v-else>{{ row.line }}</template>
        </span>
      </li>
    </ol>
  </details>
</template>

<style scoped>
/* Diagnostics, not work: one line at rest, a scroll box when opened, so hundreds of attempts cannot push the page. */
.history {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
  padding-block-start: var(--space-sm);
}

summary {
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  cursor: pointer;
}

.count {
  margin-inline-start: var(--space-xs);
  color: var(--color-fg-3);
  font-variant-numeric: tabular-nums;
}

.timeline {
  max-height: 16rem;
  margin: var(--space-sm) 0 0;
  padding: 0;
  padding-inline-end: var(--space-sm);
  overflow-y: auto;
  overscroll-behavior: contain;
  list-style: none;
}

.timeline li {
  display: grid;
  grid-template-columns: 9rem minmax(0, 1fr);
  gap: var(--space-md);
  padding-block: var(--space-2xs);
  font-size: var(--font-size-callout);
}

.timeline .at {
  color: var(--color-fg-3);
  font-variant-numeric: tabular-nums;
}

.timeline .what {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
