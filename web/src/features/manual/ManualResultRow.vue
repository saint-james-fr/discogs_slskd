<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";

import { useQualityBands } from "@/app/queries";
import QualityBadge from "@/shared/QualityBadge.vue";
import type { CatalogDto, PickedTrackDto, SuggestionDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiIconButton from "@/shared/ui/UiIconButton.vue";
import UiPill from "@/shared/ui/UiPill.vue";

import TrackStateIcon from "./TrackStateIcon.vue";
import type { DownloadState } from "./manual-store";
import { checkLabel, coverageOf, durationText, isUnverifiedRefusal } from "./manual-search";

/**
 * One folder Soulseek offered. The whole row opens the tracklist, like a collection row opens a release; the
 * Download action is its own target. The row answers the three questions a collector asks before downloading: what
 * it holds, in what quality, and whether it is worth taking.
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
  downloadAnyway: [];
}>();

const coverage = computed(() => coverageOf(props.suggestion, props.catalog));

const { bandFor } = useQualityBands();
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
/** The refusal is about a file the matcher doubts, so the user may take the folder as it is. */
const canTakeAnyway = computed(() => failure.value !== null && isUnverifiedRefusal(failure.value));

/** Anywhere on the row opens it, except a control of its own: Download, Open release, a track's take button, or
 * the open panel. Buttons inside already stop their own click, but the guard keeps the meaning explicit. */
const onRowClick = (event: MouseEvent) => {
  const target = event.target;
  if (target instanceof Element && target.closest("button, a, input, .details") !== null) {
    return;
  }
  emit("toggle");
};
</script>

<template>
  <li class="row" :data-expanded="expanded ? 'true' : undefined" @click="onRowClick">
    <div class="head">
      <UiIconButton
        :icon="expanded ? 'chevron-down' : 'chevron-right'"
        :label="expanded ? 'Hide the tracklist' : 'Show the tracklist'"
        size="sm"
        @click="emit('toggle')"
      />
      <UiCover :url="catalog?.thumbUrl" size="sm" />
      <div class="main">
        <span class="name-line">
          <button
            type="button"
            class="name"
            :title="suggestion.directory"
            :aria-expanded="expanded"
            @click="emit('toggle')"
          >
            {{ suggestion.name }}
          </button>
          <QualityBadge :tier="suggestion.tier" :band="bandFor(suggestion.tier)" />
        </span>
        <span class="meta">
          <span>{{ suggestion.peer }}</span>
          <span>·</span>
          <span>{{ suggestion.files }} {{ suggestion.files === 1 ? "file" : "files" }}</span>
          <template v-if="coverage">
            <span>·</span>
            <span :data-missing="coverage.covered < coverage.total ? 'true' : undefined">
              {{ coverage.covered }} of {{ coverage.total }} tracks
            </span>
            <TrackStateIcon
              :present="coverage.covered === coverage.total"
              :label="
                coverage.covered === coverage.total
                  ? 'All tracks present'
                  : `${String(coverage.total - coverage.covered)} ${
                      coverage.total - coverage.covered === 1 ? 'track' : 'tracks'
                    } missing`
              "
            />
          </template>
          <UiPill v-if="check" tone="warn">{{ check }}</UiPill>
          <UiPill v-if="suggestion.renumbered" tone="warn" title="Two files have the same track number">
            Numbered by file order
          </UiPill>
        </span>
      </div>
      <span class="action">
        <RouterLink v-if="started !== null" class="open" :to="{ name: 'release', params: { id: started } }"
          >Open release</RouterLink
        >
        <UiButton
          v-else
          size="sm"
          variant="primary"
          icon="download"
          class="max-shell:min-w-(--size-tap) max-shell:px-0"
          title="Download this folder"
          :busy="starting || searching"
          :disabled="searching"
          @click.stop="emit('download', null)"
        >
          <!-- Narrow shows the icon alone; the label stays for screen readers (and keeps the button's name stable). -->
          <span class="max-shell:sr-only">{{ starting ? "Starting" : "Download" }}</span>
        </UiButton>
      </span>
    </div>

    <p v-if="started !== null" class="note" role="status">Download started for “{{ suggestion.name }}”.</p>
    <p v-if="failure !== null" class="note bad" role="alert">{{ failure }}</p>
    <p v-if="canTakeAnyway" class="note-action">
      <UiButton size="sm" icon="download" @click.stop="emit('downloadAnyway')">Download anyway</UiButton>
    </p>

    <div v-if="expanded" class="details">
      <p class="folder">
        <UiIcon name="folder" size="sm" />
        <span class="folder-path" :title="suggestion.directory">{{ suggestion.directory }}</span>
      </p>
      <ul class="tracks" :aria-label="`Tracks in ${suggestion.name}`">
        <li v-for="(track, index) in tracks" :key="`${track.position}-${track.title}`">
          <span class="position">{{ track.position }}</span>
          <span class="title">{{ track.title }}</span>
          <span class="duration">{{ durationText(track.durationSeconds) }}</span>
          <span v-if="catalog" class="presence">
            <TrackStateIcon
              :present="present(index)"
              :label="present(index) ? 'Found in this folder' : 'Missing from this folder'"
            />
          </span>
          <span class="take">
            <UiIconButton
              v-if="present(index) && started === null"
              icon="download"
              :label="`Download ${track.title}`"
              size="sm"
              :disabled="starting || searching"
              @click.stop="emit('download', [track.position])"
            />
          </span>
        </li>
      </ul>
    </div>
  </li>
</template>

<style scoped>
/* Same row chrome as the library lists: a hairline between rows and the shared hover wash when open. */
.row {
  display: grid;
  gap: var(--space-xs);
  padding-block: var(--space-xs);
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.row:hover,
.row[data-expanded] {
  background: var(--color-hover);
}

.row + .row {
  border-block-start: 1px solid var(--color-line);
}

.head {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-sm);
}

.main {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.name-line {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-width: 0;
}

.name,
.meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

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
  align-items: center;
  gap: var(--space-xs);
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.meta [data-missing] {
  color: var(--color-warn);
}

.action {
  display: flex;
  align-items: center;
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

.note-action {
  margin: 0;
  margin-inline-start: calc(var(--size-control-md) + var(--space-sm));
}

.note.bad {
  color: var(--color-bad);
}

.details {
  display: grid;
  gap: var(--space-sm);
  margin-inline-start: calc(var(--size-control-md) + var(--space-sm));
}

/* The row says the folder's own name; the whole path is what tells two rips of one album apart. */
.folder {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2xs);
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.folder-path {
  min-width: 0;
  overflow-wrap: anywhere;
  user-select: text;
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

.presence,
.take {
  display: inline-flex;
}
</style>
