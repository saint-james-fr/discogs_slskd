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
  /** The last search, already written for a person: it anchors the card in time, where History has the detail. */
  meta?: string | undefined;
}>();

const emit = defineEmits<{ open: [] }>();

const summary = computed(() => coverageSummary(props));
const percent = computed(() =>
  summary.value.total === 0 ? 0 : Math.round((summary.value.covered / summary.value.total) * 100),
);
</script>

<template>
  <article class="sources" :data-tone="summary.tone" aria-labelledby="sources-title">
    <header class="sources-head">
      <h2 id="sources-title">Sources</h2>
      <UiButton v-if="candidates.length > 0" size="sm" icon="list" @click="emit('open')">
        Open sources
      </UiButton>
    </header>

    <!-- The page's one figure: how much of the release the folders actually hold. -->
    <div v-if="summary.total > 0" class="figure">
      <p class="count">
        <strong>{{ summary.covered }}</strong>
        of {{ summary.total }} {{ summary.total === 1 ? "track" : "tracks" }} covered
      </p>
      <div class="meter" aria-hidden="true">
        <span class="fill" :style="{ width: `${percent}%` }" />
      </div>
    </div>

    <p class="line">{{ summary.line }}</p>
    <p v-if="meta" class="meta">{{ meta }}</p>
  </article>
</template>

<style scoped>
/* The page's most important card: the one figure that answers "will I get it", and the one door into the folders. */
.sources {
  display: grid;
  gap: var(--space-sm);
  padding: var(--space-lg) var(--space-xl);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

/* An incomplete release is marked at its edge and in its figure; painting the whole card warning hides both. */
.sources[data-tone="warn"] {
  border-inline-start: 3px solid var(--color-warn);
}

.sources-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
}

h2 {
  margin: 0;
  font-size: var(--font-size-title-2);
  line-height: var(--line-height-title-2);
}

.figure {
  display: grid;
  gap: var(--space-xs);
  max-inline-size: 44rem;
}

.count {
  margin: 0;
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
  color: var(--color-fg-2);
}

.count strong {
  font-size: var(--font-size-title-1);
  line-height: var(--line-height-title-1);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
  color: var(--color-fg);
}

.sources[data-tone="warn"] .count strong {
  color: var(--color-warn);
}

.meter {
  block-size: 4px;
  border-radius: var(--radius-pill);
  background-color: var(--color-line);
  overflow: hidden;
}

.fill {
  display: block;
  block-size: 100%;
  border-radius: var(--radius-pill);
  background-color: var(--color-ok);
  transition: width var(--duration-fast) var(--ease-out);
}

.sources[data-tone="warn"] .fill {
  background-color: var(--color-warn);
}

.line {
  margin: 0;
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
  color: var(--color-fg-2);
  overflow-wrap: anywhere;
}

.meta {
  margin: 0;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  color: var(--color-fg-2);
  overflow-wrap: anywhere;
}
</style>
