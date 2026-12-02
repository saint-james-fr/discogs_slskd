<script setup lang="ts">
import { computed, ref } from "vue";

import type { JobFailureDto, TimelineRowDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";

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

/** The card is the recent past; the API already sends newest-first. */
const PREVIEW = 4;
const STEP = 10;
const visible = ref(PREVIEW);
const rows = computed(() => timeline.slice(0, visible.value));
const rest = computed(() => Math.max(0, timeline.length - rows.value.length));

const showMore = () => {
  visible.value = Math.min(visible.value + STEP, timeline.length);
};
</script>

<template>
  <article class="activity" aria-labelledby="activity-title">
    <header class="head">
      <h2 id="activity-title">Activity</h2>
      <UiButton v-if="rest > 0" variant="plain" size="sm" @click="showMore">
        Show {{ Math.min(STEP, rest) }} more
      </UiButton>
      <UiButton v-else-if="timeline.length > PREVIEW" variant="plain" size="sm" @click="visible = PREVIEW">
        Show less
      </UiButton>
    </header>

    <ReleaseFailures v-if="failures.length > 0" :failures="failures" />

    <ol v-if="rows.length > 0" class="timeline" aria-label="Activity">
      <li v-for="(row, index) in rows" :key="`${String(row.at)}-${String(index)}`">
        <span class="dot" :data-kind="row.kind === 'compacted' ? 'warn' : 'neutral'" aria-hidden="true" />
        <span class="what">
          <template v-if="row.kind === 'compacted'"> {{ row.attempts }} attempts · {{ row.line }} </template>
          <template v-else>{{ row.line }}</template>
        </span>
        <time class="at">{{ when(row.at) }}</time>
      </li>
    </ol>
    <p v-else class="empty">Nothing has happened on this release yet.</p>
  </article>
</template>

<style scoped>
/* The release's recent past, beside the sources: both answer "what is going on here". */
.activity {
  display: grid;
  align-content: start;
  gap: var(--space-sm);
  padding: var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
}

h2 {
  margin: 0;
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
}

.timeline {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}

.timeline li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: baseline;
  gap: var(--space-sm);
  padding-block: var(--space-xs);
  font-size: var(--font-size-callout);
}

.timeline li + li {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.dot {
  align-self: center;
  inline-size: 6px;
  block-size: 6px;
  border-radius: var(--radius-pill);
  background-color: var(--color-fg-3);
}

.dot[data-kind="warn"] {
  background-color: var(--color-warn);
}

.what {
  min-width: 0;
  overflow-wrap: anywhere;
}

.at {
  color: var(--color-fg-2);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.empty {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}
</style>
