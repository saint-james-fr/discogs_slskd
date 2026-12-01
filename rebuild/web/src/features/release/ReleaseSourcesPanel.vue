<script setup lang="ts">
import { computed } from "vue";

import type { CandidateDto, TrackRow } from "@/shared/ipc";
import { tierLabel } from "@/shared/quality-tier";
import UiButton from "@/shared/ui/UiButton.vue";
import UiPill from "@/shared/ui/UiPill.vue";

const props = defineProps<{
  candidates: readonly CandidateDto[];
  tracks: readonly TrackRow[];
  /** Positions no source holds: the line says so rather than leaving the reader to count. */
  missing: readonly string[];
}>();

const emit = defineEmits<{ open: [] }>();

const shown = computed(() => props.candidates.slice(0, 3));

/** The tracks this folder holds, by position: "Covers A, B1". */
const covers = (candidate: CandidateDto) => {
  const held = props.tracks
    .map((track, index) => ((candidate.tracks[index] ?? null) !== null ? track.position : null))
    .filter((position): position is string => position !== null);
  return held.length === 0 ? "No track in the tracklist" : `Covers ${held.join(", ")}`;
};

const rest = computed(() => Math.max(0, props.candidates.length - shown.value.length));
const missingLine = computed(() => {
  if (props.missing.length === 0) {
    return rest.value > 0 ? `${String(rest.value)} more checked.` : undefined;
  }
  const tail = `${props.missing.join(", ")} no source yet`;
  return rest.value > 0 ? `${String(rest.value)} more checked; ${tail}.` : `${tail}.`;
});
</script>

<template>
  <article class="sources" aria-labelledby="sources-title">
    <header class="head">
      <h2 id="sources-title">Sources</h2>
      <UiButton v-if="candidates.length > 0" size="sm" icon="list" @click="emit('open')">
        Open sources
      </UiButton>
    </header>

    <p v-if="candidates.length === 0" class="empty">No folder has turned up for this release yet.</p>
    <ul v-else class="list">
      <li v-for="candidate in shown" :key="`${candidate.peer}-${candidate.directory}`">
        <span class="peer" :title="candidate.directory">{{ candidate.peer }}</span>
        <UiPill tone="neutral">{{ tierLabel[candidate.tier] }}</UiPill>
        <span class="covers">{{ covers(candidate) }}</span>
      </li>
    </ul>
    <p v-if="missingLine" class="rest">{{ missingLine }}</p>
  </article>
</template>

<style scoped>
.sources {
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

.list {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.list li {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding-block: var(--space-2xs);
  font-size: var(--font-size-body);
}

.list li + li {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.peer {
  min-width: 0;
  overflow: hidden;
  font-weight: var(--font-weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.covers {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.empty,
.rest {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}
</style>
