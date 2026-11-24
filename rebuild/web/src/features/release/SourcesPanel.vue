<script setup lang="ts">
import { computed } from "vue";

import type { CandidateDto, TrackRow } from "@/shared/ipc";
import { tierLabel } from "@/shared/quality-tier";
import UiButton from "@/shared/ui/UiButton.vue";
import UiPill from "@/shared/ui/UiPill.vue";

import { availability, sizeCheck } from "./candidate-text";
import type { SourceScope } from "./source-scope";
import CandidatesTable from "./CandidatesTable.vue";
import ComparisonView from "./ComparisonView.vue";

const props = defineProps<{
  open: boolean;
  scope: SourceScope;
  tracks: readonly TrackRow[];
  candidates: readonly CandidateDto[];
  contested: boolean;
  comparison: readonly number[];
  busyTrack: string | null;
}>();

const emit = defineEmits<{
  close: [];
  downloadTrack: [position: string];
  downloadAll: [];
}>();

const track = computed(() => {
  if (props.scope.kind !== "track") {
    return undefined;
  }
  return props.tracks[props.scope.index];
});

const trackSources = computed(() => {
  if (props.scope.kind !== "track") {
    return [];
  }
  const index = props.scope.index;
  return props.candidates.filter((candidate) => candidate.covers[index]);
});

const coveredTracks = computed(
  () =>
    props.tracks.filter((_, index) => props.candidates.some((candidate) => candidate.covers[index])).length,
);

const title = computed(() =>
  props.scope.kind === "track" && track.value
    ? `Sources for ${props.scope.position} — ${track.value.title}`
    : "Sources for this release",
);

const close = () => {
  emit("close");
};
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="scrim" @click.self="close" @keydown.esc="close">
      <aside class="sources-panel" role="dialog" aria-modal="true" :aria-label="title">
        <header class="panel-head">
          <div>
            <h2>{{ title }}</h2>
            <p v-if="scope.kind === 'release'" class="summary">
              {{ candidates.length }} {{ candidates.length === 1 ? "source" : "sources" }} ·
              {{ coveredTracks }}/{{ tracks.length }} tracks covered
            </p>
            <p v-else-if="track" class="summary">
              {{ track.position }} · {{ track.title }} · {{ trackSources.length }}
              {{ trackSources.length === 1 ? "source" : "sources" }}
            </p>
          </div>
          <UiButton variant="plain" size="sm" icon="x" @click="close">Close sources</UiButton>
        </header>

        <template v-if="scope.kind === 'track'">
          <p v-if="trackSources.length === 0" class="empty">
            No source holds this track. Hunt now, or wait for the automatic retry.
          </p>
          <template v-else>
            <p class="lead">Best first: format, then the size check and the peer's speed.</p>
            <table :aria-label="`Sources for ${scope.position}`">
              <thead>
                <tr>
                  <th scope="col">Peer</th>
                  <th scope="col">Format</th>
                  <th scope="col">Size check</th>
                  <th scope="col">Match</th>
                  <th scope="col">Availability</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="candidate in trackSources" :key="`${candidate.peer}\n${candidate.directory}`">
                  <td :title="candidate.directory">{{ candidate.peer }}</td>
                  <td>{{ tierLabel[candidate.tier] }}</td>
                  <td>
                    <UiPill :tone="sizeCheck(candidate).tone">{{ sizeCheck(candidate).label }}</UiPill>
                  </td>
                  <td>{{ availability(candidate) }}</td>
                  <td>
                    <UiButton
                      size="sm"
                      variant="primary"
                      icon="download"
                      :busy="busyTrack === scope.position"
                      @click="emit('downloadTrack', scope.position)"
                      >Download</UiButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </template>
        </template>

        <template v-else>
          <div class="plan">
            <p>
              <strong>{{ coveredTracks }}/{{ tracks.length }}</strong> tracks have a source. The app picks the
              best source for each missing track.
            </p>
            <UiButton
              v-if="candidates.length > 0"
              variant="primary"
              icon="download"
              @click="emit('downloadAll')"
              >Download found</UiButton
            >
          </div>
          <h3 id="candidates-title">All sources</h3>
          <p id="candidates-order" class="lead">
            Best first: tracks held, then format, then the size check and the peer's speed.
          </p>
          <CandidatesTable :candidates="candidates" :track-count="tracks.length" />
          <ComparisonView
            v-if="contested && comparison.length > 1"
            :candidates="candidates"
            :columns="comparison"
            :tracks="tracks"
          />
          <h3>Tracks and their source</h3>
          <ul class="coverage">
            <li v-for="(row, index) in tracks" :key="row.position">
              <span class="pos">{{ row.position }}</span>
              <span class="name">{{ row.title }}</span>
              <span class="who">
                {{ candidates.find((candidate) => candidate.covers[index])?.peer ?? "No source" }}
              </span>
              <UiButton
                v-if="row.wanted && !row.filed && candidates.some((candidate) => candidate.covers[index])"
                size="sm"
                :busy="busyTrack === row.position"
                @click="emit('downloadTrack', row.position)"
                >Download</UiButton
              >
            </li>
          </ul>
        </template>
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
  display: flex;
  justify-content: flex-end;
  background-color: var(--color-scrim);
}

.sources-panel {
  width: min(46rem, 100vw);
  height: 100%;
  overflow: auto;
  padding: var(--space-xl);
  border-inline-start: var(--border-hairline) solid var(--color-hairline);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
}

.panel-head {
  display: flex;
  align-items: start;
  justify-content: space-between;
  gap: var(--space-md);
  margin-block-end: var(--space-lg);
}

.panel-head h2 {
  margin: 0;
  font-size: var(--font-size-title-2);
  line-height: var(--line-height-title-2);
}

.summary,
.lead,
.empty,
.plan p {
  margin: var(--space-2xs) 0 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.plan {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  margin-block-end: var(--space-lg);
}

.plan p {
  margin: 0;
}

h3 {
  margin: var(--space-lg) 0 var(--space-xs);
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-callout);
}

th,
td {
  padding: var(--space-xs) var(--space-sm);
  text-align: start;
  border-block-end: var(--border-hairline) solid var(--color-hairline);
}

th {
  color: var(--color-fg-3);
  font-weight: var(--font-weight-medium);
}

.coverage {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.coverage li {
  display: grid;
  grid-template-columns: 3rem minmax(0, 1fr) minmax(8rem, 12rem) auto;
  align-items: center;
  gap: var(--space-sm);
  padding-block: var(--space-xs);
  border-block-end: var(--border-hairline) solid var(--color-hairline);
}

.pos,
.who {
  color: var(--color-fg-3);
}

.name,
.who {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
