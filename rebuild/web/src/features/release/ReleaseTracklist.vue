<script setup lang="ts">
import { useMutation } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import {
  commands,
  errorMessage,
  type PickDto,
  type ReleaseView,
  type TrackPickDto,
  type TrackRow,
} from "@/shared/ipc";
import { useQualityBands } from "@/app/queries";
import QualityBadge from "@/shared/QualityBadge.vue";
import { tierOfFile } from "@/shared/quality-tier";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiPill from "@/shared/ui/UiPill.vue";

import { trackState } from "./candidate-text";
import { fileQuality } from "./file-quality";
import { belowFloorPicks } from "./take-anyway";
import { useGapSelection } from "./use-gap-selection";

const { view, downloadingTrack, downloading } = defineProps<{
  view: ReleaseView;
  /** The one row whose pick is being queued; null when the release-level action is the busy one. */
  downloadingTrack: string | null;
  /** A release-level or selection download is in flight. */
  downloading: boolean;
}>();

const emit = defineEmits<{
  download: [pick: TrackPickDto];
  downloadSelected: [picks: TrackPickDto[]];
  takeAnyway: [picks: PickDto[]];
  openSources: [index: number, position: string];
}>();

const { bandFor } = useQualityBands();

/** The release page's one selection: gaps on the page, picks in the plan. */
const selection = useGapSelection(() => view.tracks);
watch(() => view.tracks, selection.reconcile);

const picks = computed(() => new Map(view.plan.picks.map((pick) => [pick.position, pick])));
const leftOut = computed(() => new Map(view.plan.leftOut.map((left) => [left.position, left.why] as const)));
const transfers = computed(
  () => new Map(view.activeTransfers.map((transfer) => [transfer.position, transfer])),
);

const selectedPicks = computed(() => view.plan.picks.filter((pick) => selection.isPicked(pick.position)));

const rowIndex = (position: string) => view.tracks.findIndex((track) => track.position === position);

/** What the plan says for a track: a pick, or why there is none. */
const availability = (track: TrackRow) => {
  const reason = leftOut.value.get(track.position);
  if (reason === "below_floor") {
    return "below-floor" as const;
  }
  if (reason === "no_source") {
    return "no-source" as const;
  }
  return "pick" as const;
};

/** A transfer's file: the source it is coming from, aligned to this track. */
const transferFile = (track: TrackRow) => {
  const transfer = transfers.value.get(track.position);
  if (!transfer) {
    return null;
  }
  const index = rowIndex(track.position);
  const candidate = view.candidates.find(
    (each) => each.peer === transfer.peer && (each.tracks[index] ?? null) !== null,
  );
  return candidate?.tracks[index] ?? null;
};

const fileFor = (track: TrackRow) => {
  if (track.filed) {
    return null;
  }
  return picks.value.get(track.position)?.file ?? transferFile(track);
};

/** What the quality cell shows: the file, its tier for the badge's hue, and the floor verdict for a transfer. */
const qualityBadge = (track: TrackRow) => {
  const file = fileFor(track);
  return {
    show: file !== null,
    tier: tierOfFile(file),
    label: file ? fileQuality(file) : "",
    band: bandFor(tierOfFile(file)),
  };
};

const unverified = (track: TrackRow) => picks.value.get(track.position)?.verified === false;

const source = (track: TrackRow) => {
  if (track.filed) {
    return "In library";
  }
  if (!track.wanted) {
    return "—";
  }
  const transfer = transfers.value.get(track.position);
  if (transfer) {
    return transfer.peer;
  }
  return picks.value.get(track.position)?.peer ?? "—";
};

/** Other peers that also hold this track; a `+2` is the hint that a choice exists. */
const others = (track: TrackRow) => {
  if (track.filed || !track.wanted) {
    return 0;
  }
  const index = rowIndex(track.position);
  const peers = new Set(
    view.candidates
      .filter((candidate) => (candidate.tracks[index] ?? null) !== null)
      .map((candidate) => candidate.peer),
  );
  peers.delete(source(track));
  return peers.size;
};

const hasSources = (index: number) =>
  view.candidates.some((candidate) => (candidate.tracks[index] ?? null) !== null);

const canSearchNow = (track: TrackRow) => track.huntMisses !== null && !track.filed && track.wanted;

const openSources = (track: TrackRow, index: number) => {
  emit("openSources", index, track.position);
};

const downloadRow = (track: TrackRow) => {
  const pick = picks.value.get(track.position);
  if (pick) {
    emit("download", pick);
  }
};

const takeAnyway = (track: TrackRow) => {
  const picked = belowFloorPicks(view, [track.position]);
  if (picked.length > 0) {
    emit("takeAnyway", picked);
  }
};

const searchNow = useMutation({
  mutationFn: (position: string) => commands.searchTrackNow(view.release.id, position),
});
const searching = ref<string | null>(null);
const search = (position: string) => {
  searching.value = position;
  searchNow.mutate(position, {
    onSettled: () => {
      searching.value = null;
    },
  });
};

const duration = (track: TrackRow) => {
  if (track.durationSeconds === null) {
    return "—";
  }
  const minutes = Math.floor(track.durationSeconds / 60);
  const seconds = String(track.durationSeconds % 60).padStart(2, "0");
  return `${String(minutes)}:${seconds}`;
};
</script>

<template>
  <section class="tracklist" aria-labelledby="tracklist-title">
    <h2 id="tracklist-title">Tracklist</h2>
    <p v-if="view.tracks.length === 0">
      {{
        view.release.status === "no_tracks"
          ? "Discogs lists no tracks for this release, or the tracklist hasn't been fetched yet."
          : "No tracks."
      }}
    </p>
    <template v-else>
      <div v-if="selection.count.value > 0" class="gap-band" role="group" aria-label="Missing tracks">
        <p class="gap-line">
          <strong>{{ String(selection.count.value) }}</strong>
          {{ selection.count.value === 1 ? "track is" : "tracks are" }} still missing.
          <span v-if="view.release.hunting" class="muted">
            Hunting {{ String(selection.count.value) }} missing
            {{ selection.count.value === 1 ? "track" : "tracks" }}.
          </span>
        </p>
        <div class="gap-actions">
          <UiButton v-if="selection.count.value > 1" variant="plain" size="sm" @click="selection.toggleAll">
            {{ selection.allPicked.value ? "Clear selection" : "Select missing" }}
          </UiButton>
          <UiButton
            v-if="selectedPicks.length > 0"
            variant="primary"
            size="sm"
            icon="download"
            :busy="downloading"
            @click="emit('downloadSelected', selectedPicks)"
          >
            Download {{ String(selectedPicks.length) }} selected
          </UiButton>
        </div>
      </div>
      <div class="tracklist-head small muted" aria-hidden="true">
        <span class="pick" />
        <span class="position">#</span>
        <span class="title">Track</span>
        <span class="quality">Quality</span>
        <span class="source">Source</span>
        <span class="state">State</span>
        <span class="row-actions" />
      </div>
      <ul class="rows" aria-labelledby="tracklist-title">
        <li
          v-for="(track, index) in view.tracks"
          :key="track.position"
          :class="{ 'is-filed': track.filed, 'is-unwanted': !track.wanted }"
        >
          <span class="pick">
            <UiCheckbox
              v-if="track.wanted && !track.filed"
              :model-value="selection.isPicked(track.position)"
              :label="`Queue ${track.title}`"
              hide-label
              @update:model-value="selection.toggle(track.position)"
            />
          </span>
          <span class="position muted">{{ track.position }}</span>
          <span class="title" :title="track.title">
            <span class="name">{{ track.title }}</span>
            <span class="duration muted small">{{ duration(track) }}</span>
          </span>
          <button
            v-if="hasSources(index) && !track.filed && track.wanted"
            class="quality cell-button"
            :aria-label="`Sources and quality for ${track.position}`"
            @click="openSources(track, index)"
          >
            <template v-if="qualityBadge(track).show">
              <QualityBadge
                :tier="qualityBadge(track).tier"
                :label="qualityBadge(track).label"
                :band="qualityBadge(track).band"
              />
            </template>
            <span v-else class="muted small">—</span>
            <span v-if="unverified(track)" class="unverified" title="The file name is a fuzzy match">
              unverified
            </span>
          </button>
          <template v-else>
            <QualityBadge
              v-if="qualityBadge(track).show"
              :tier="qualityBadge(track).tier"
              :label="qualityBadge(track).label"
              :band="qualityBadge(track).band"
            />
            <span v-else class="quality muted small">—</span>
          </template>
          <button
            v-if="hasSources(index) && !track.filed && track.wanted"
            class="source cell-button"
            :aria-label="`Sources for ${track.position}`"
            @click="openSources(track, index)"
          >
            {{ source(track) }}
            <span v-if="others(track) > 0" class="others muted">+{{ String(others(track)) }}</span>
          </button>
          <span v-else class="source muted small">{{ source(track) }}</span>
          <span class="state" :title="trackState(track, availability(track), view.activeTransfers).label">
            <UiPill :tone="trackState(track, availability(track), view.activeTransfers).tone">
              {{ trackState(track, availability(track), view.activeTransfers).label }}
            </UiPill>
          </span>
          <span class="row-actions">
            <UiButton
              v-if="picks.has(track.position) && track.wanted && !track.filed"
              size="sm"
              icon="download"
              :busy="downloadingTrack === track.position"
              @click="downloadRow(track)"
            >
              Download
            </UiButton>
            <UiButton
              v-else-if="availability(track) === 'below-floor' && track.wanted && !track.filed"
              size="sm"
              :busy="downloadingTrack === track.position"
              @click="takeAnyway(track)"
            >
              Take anyway
            </UiButton>
            <UiButton
              v-else-if="canSearchNow(track)"
              variant="plain"
              size="sm"
              icon="search"
              :busy="searching === track.position"
              @click="search(track.position)"
            >
              Search now
            </UiButton>
          </span>
        </li>
      </ul>
    </template>
    <p v-if="searchNow.error.value" role="alert">{{ errorMessage(searchNow.error.value) }}</p>
  </section>
</template>

<style scoped>
.tracklist {
  display: grid;
  gap: var(--space-md);
}

h2 {
  margin: 0;
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
}

/* The head and every row share one grid, so a column is a column. */
.tracklist-head,
.rows li {
  display: grid;
  grid-template-columns:
    var(--size-icon-md) 3.5rem minmax(0, 1fr) 7.5rem minmax(7rem, 11rem) 10rem
    7.5rem;
  align-items: center;
  gap: var(--space-md);
}

.rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.rows li {
  min-height: var(--size-row);
  border-block-end: 1px solid var(--color-line);
}

.rows li.is-unwanted {
  opacity: var(--opacity-dimmed);
}

.pick {
  display: flex;
  align-items: center;
  justify-content: center;
}

.position,
.duration,
.quality,
.source,
.state {
  min-width: 0;
}

.position,
.duration {
  font-variant-numeric: tabular-nums;
}

.title {
  display: flex;
  align-items: baseline;
  gap: var(--space-sm);
  min-width: 0;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.duration {
  flex: none;
}

/* Quality and source are buttons: the whole cell is the way into the source list. */
.cell-button {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-fg);
  font: inherit;
  text-align: start;
  text-decoration: underline;
  text-decoration-color: var(--color-hairline);
  text-underline-offset: 0.2em;
  cursor: pointer;
}

.cell-button:hover {
  text-decoration-color: var(--color-fg);
}

.quality {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.unverified,
.others {
  flex: none;
  font-size: var(--font-size-caption);
  color: var(--color-warn);
}

.others {
  color: var(--color-fg-3);
}

.source {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* A long retry sentence must not paint over the source column. The cell clips, the title keeps the sentence. */
.state {
  overflow: hidden;
}

.state :deep(.pill) {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-actions {
  display: flex;
  justify-content: flex-end;
  padding-inline-end: var(--space-xs);
}

.gap-band {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding-block: var(--space-sm);
}

.gap-line {
  margin: 0;
  font-size: var(--font-size-callout);
}

.gap-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

/* A half-screen window cannot show seven columns; the tracklist scrolls rather than crushing them. */
@media (width <= 900px) {
  .tracklist {
    overflow-x: auto;
  }

  .tracklist-head,
  .rows li {
    min-width: 44rem;
  }
}
</style>
