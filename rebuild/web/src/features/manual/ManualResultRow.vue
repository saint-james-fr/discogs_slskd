<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";

import type { CatalogDto, PickedTrackDto, SuggestionDto } from "@/shared/ipc";
import { tierLabel } from "@/shared/quality-tier";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiIconButton from "@/shared/ui/UiIconButton.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";

import type { DownloadState } from "./manual-store";
import { checkLabel, coverageOf, durationText } from "./manual-search";

/**
 * One folder Soulseek offered. The row answers the three questions a collector asks before downloading: what it
 * holds, in what quality, and whether it is worth taking — so the tracklist opens inline instead of being a separate
 * page, and one track can be taken without taking the album.
 */
const props = defineProps<{
  suggestion: SuggestionDto;
  catalog: CatalogDto | null;
  expanded: boolean;
  download: DownloadState | undefined;
  /** Still searching: the folder is on screen but the lookup that names it is not final yet. */
  searching: boolean;
}>();

const emit = defineEmits<{
  toggle: [];
  download: [positions: string[] | null];
}>();

const coverage = computed(() => coverageOf(props.suggestion, props.catalog));
const check = computed(() => checkLabel(props.suggestion.check));

/** The rows to show: the catalog's tracklist when linked (so missing tracks are visible), the folder's own files
 * when nothing named them. */
const tracks = computed<PickedTrackDto[]>(() =>
  props.catalog === null ? props.suggestion.tracks : props.catalog.tracks,
);

/** With a catalog, a track is present when the folder covers it. Without one, every listed file is present: they
 * came from the folder itself. */
const present = (index: number): boolean =>
  props.catalog === null ? true : (props.suggestion.coverage[index] ?? false);

const starting = computed(() => props.download?.status === "starting");
const started = computed(() => (props.download?.status === "started" ? props.download.release : null));
const failure = computed(() => (props.download?.status === "failed" ? props.download.error : null));

const tierTone = (tier: SuggestionDto["tier"]): PillTone => {
  switch (tier) {
    case "wav":
    case "flac":
    case "alac":
      return "ok";
    case "mp3_320":
      return "neutral";
    case "mp3_low":
    case "other":
      return "warn";
    default: {
      const unhandled: never = tier;
      return unhandled;
    }
  }
};
</script>

<template>
  <li class="row" :data-expanded="expanded ? 'true' : undefined">
    <div class="head">
      <UiIconButton
        :icon="expanded ? 'chevron-down' : 'chevron-right'"
        :label="expanded ? 'Hide the tracklist' : 'Show the tracklist'"
        size="sm"
        @click="emit('toggle')"
      />
      <UiCover v-if="catalog" :url="catalog.thumbUrl" size="sm" />
      <div class="main">
        <button
          type="button"
          class="name"
          :title="suggestion.directory"
          :aria-expanded="expanded"
          @click="emit('toggle')"
        >
          {{ suggestion.name }}
        </button>
        <span class="meta">
          <span>{{ suggestion.peer }}</span>
          <span>·</span>
          <span>{{ suggestion.files }} {{ suggestion.files === 1 ? "file" : "files" }}</span>
          <template v-if="coverage">
            <span>·</span>
            <span :data-missing="coverage.covered < coverage.total ? 'true' : undefined">
              {{ coverage.covered }} of {{ coverage.total }} tracks
            </span>
          </template>
        </span>
      </div>
      <span class="badges">
        <UiPill :tone="tierTone(suggestion.tier)">{{ tierLabel[suggestion.tier] }}</UiPill>
        <UiPill v-if="check" tone="warn">{{ check }}</UiPill>
      </span>
      <span class="action">
        <RouterLink v-if="started !== null" class="open" :to="{ name: 'release', params: { id: started } }"
          >Open release</RouterLink
        >
        <UiButton
          v-else
          size="sm"
          variant="primary"
          icon="download"
          :busy="starting || searching"
          :disabled="searching"
          @click="emit('download', null)"
        >
          {{ starting ? "Starting" : "Download" }}
        </UiButton>
      </span>
    </div>

    <p v-if="started !== null" class="note" role="status">Download started for “{{ suggestion.name }}”.</p>
    <p v-if="failure !== null" class="note bad" role="alert">{{ failure }}</p>

    <div v-if="expanded" class="details">
      <ul class="tracks" :aria-label="`Tracks in ${suggestion.name}`">
        <li v-for="(track, index) in tracks" :key="`${track.position}-${track.title}`">
          <span class="position">{{ track.position }}</span>
          <span class="title">{{ track.title }}</span>
          <span class="duration">{{ durationText(track.durationSeconds) }}</span>
          <span v-if="catalog" class="presence">
            <UiPill v-if="present(index)" tone="ok">Found</UiPill>
            <UiPill v-else tone="warn">Missing</UiPill>
          </span>
          <span class="take">
            <UiIconButton
              v-if="present(index) && started === null"
              icon="download"
              :label="`Download ${track.title}`"
              size="sm"
              :disabled="starting || searching"
              @click="emit('download', [track.position])"
            />
          </span>
        </li>
      </ul>
      <UiButton
        v-if="started === null"
        size="sm"
        icon="download"
        :busy="starting || searching"
        :disabled="searching"
        @click="emit('download', null)"
      >
        Download all tracks
      </UiButton>
    </div>
  </li>
</template>

<style scoped>
.row {
  display: grid;
  gap: var(--space-xs);
  padding-block: var(--space-sm);
}

.row + .row {
  border-block-start: 1px solid var(--color-line);
}

.head {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: var(--space-sm);
}

.main {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.name,
.meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Clicking the folder name opens its tracklist too: the row is the thing the user is inspecting, and the chevron
   is the keyboard-visible twin of this. */
.name {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: var(--font-weight-medium);
  text-align: start;
  cursor: pointer;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.meta [data-missing] {
  color: var(--color-warn);
}

.badges {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}

.action {
  display: flex;
  justify-content: flex-end;
}

.open {
  display: inline-flex;
  align-items: center;
  min-height: var(--size-control-sm);
  padding-inline: var(--space-md);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-2);
  color: var(--color-fg);
  font-size: var(--font-size-callout);
  text-decoration: none;
}

.note {
  margin: 0;
  margin-inline-start: calc(var(--size-control-md) + var(--space-sm));
  color: var(--color-ok);
  font-size: var(--font-size-callout);
}

.note.bad {
  color: var(--color-bad);
}

.details {
  display: grid;
  gap: var(--space-sm);
  justify-items: start;
  margin-inline-start: calc(var(--size-control-md) + var(--space-sm));
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-2);
}

.tracks {
  display: grid;
  gap: var(--space-2xs);
  width: 100%;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tracks li {
  display: grid;
  grid-template-columns: 3rem minmax(0, 1fr) 3rem auto auto;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-callout);
}

.position,
.duration {
  color: var(--color-fg-3);
  font-variant-numeric: tabular-nums;
}

.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.take {
  display: inline-flex;
}
</style>
