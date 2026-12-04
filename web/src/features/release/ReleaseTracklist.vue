<script setup lang="ts">
import { useMutation } from "@tanstack/vue-query";
import { computed, ref } from "vue";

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
import UiMenuButton from "@/shared/ui/UiMenuButton.vue";
import type { MenuItem } from "@/shared/ui/menu";
import UiPill from "@/shared/ui/UiPill.vue";

import { trackDetail, trackState } from "./candidate-text";
import { fileQuality } from "./file-quality";
import { belowFloorPicks } from "./take-anyway";

const { view, downloadingTrack } = defineProps<{
  view: ReleaseView;
  /** The one row whose pick is being queued; null when the release-level action is the busy one. */
  downloadingTrack: string | null;
}>();

const emit = defineEmits<{
  download: [pick: TrackPickDto];
  takeAnyway: [picks: PickDto[]];
  openSources: [index: number, position: string];
  deleteFromLibrary: [track: TrackRow];
  removeTrack: [track: TrackRow];
  manualSearch: [track: TrackRow];
}>();

const { bandFor } = useQualityBands();

const picks = computed(() => new Map(view.plan.picks.map((pick) => [pick.position, pick])));
const leftOut = computed(() => new Map(view.plan.leftOut.map((left) => [left.position, left.why] as const)));
const transfers = computed(
  () => new Map(view.activeTransfers.map((transfer) => [transfer.position, transfer])),
);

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

const huntTrack = useMutation({
  mutationFn: (position: string) => commands.huntTrack(view.release.id, position),
});
const huntingTrack = ref<string | null>(null);
const huntUnwanted = (position: string) => {
  huntingTrack.value = position;
  huntTrack.mutate(position, {
    onSettled: () => {
      huntingTrack.value = null;
    },
  });
};

/** The line under the name: how long it is, and what the hunt or the retry ladder is doing. */
const subtitle = (track: TrackRow) => {
  const parts: string[] = [];
  if (track.durationSeconds !== null) {
    parts.push(duration(track));
  }
  const detail = trackDetail(track, view.activeTransfers);
  if (detail !== undefined) {
    parts.push(detail);
  }
  return parts.join(" · ");
};

const duration = (track: TrackRow) => {
  if (track.durationSeconds === null) {
    return "—";
  }
  const minutes = Math.floor(track.durationSeconds / 60);
  const seconds = String(track.durationSeconds % 60).padStart(2, "0");
  return `${String(minutes)}:${seconds}`;
};

/** The row whose menu is open keeps its actions visible even while focus is in the teleported panel. */
const openMenuFor = ref<string | null>(null);
const menuOpened = (position: string, isOpen: boolean) => {
  if (isOpen) {
    openMenuFor.value = position;
  } else if (openMenuFor.value === position) {
    openMenuFor.value = null;
  }
};

/** The row's secondary verbs: the file, the row, or a search this app cannot run automatically. */
const rowMenu = (track: TrackRow): MenuItem[] => {
  const items: MenuItem[] = [{ key: "manual-search", label: "Manual search", icon: "search" }];
  if (track.filed) {
    items.push({
      key: "delete-library",
      label: "Delete file from library",
      icon: "trash",
      danger: true,
    });
  }
  const downloading = view.activeTransfers.some((transfer) => transfer.position === track.position);
  const remove: MenuItem = {
    key: "remove-track",
    label: "Remove track",
    icon: "x-circle",
    danger: true,
    disabled: downloading,
  };
  if (downloading) {
    remove.hint = "Cancel the download first";
  }
  items.push(remove);
  return items;
};

const chooseMenu = (track: TrackRow, key: string) => {
  switch (key) {
    case "manual-search":
      emit("manualSearch", track);
      break;
    case "delete-library":
      emit("deleteFromLibrary", track);
      break;
    case "remove-track":
      emit("removeTrack", track);
      break;
    default:
      break;
  }
};
</script>

<template>
  <section class="tracklist" aria-labelledby="tracklist-title">
    <header class="tracklist-head-row">
      <h2 id="tracklist-title">Tracklist</h2>
      <span class="count">{{ view.tracks.length }} tracks</span>
    </header>
    <p v-if="view.tracks.length === 0">
      {{
        view.release.status === "no_tracks"
          ? "Discogs lists no tracks for this release, or the tracklist hasn't been fetched yet."
          : "No tracks."
      }}
    </p>
    <template v-else>
      <div class="tracklist-scroll">
        <div class="tracklist-head small muted" aria-hidden="true">
          <span class="position">#</span>
          <span class="title">Track</span>
          <span class="quality">Quality</span>
          <span class="state">State</span>
          <span class="row-actions" />
        </div>
        <ul class="rows" aria-labelledby="tracklist-title">
          <li
            v-for="(track, index) in view.tracks"
            :key="track.position"
            :class="{
              'is-filed': track.filed,
              'is-unwanted': !track.wanted,
              'is-menu-open': openMenuFor === track.position,
            }"
          >
            <span class="position muted">{{ track.position }}</span>
            <span class="title" :title="track.title">
              <span class="name">{{ track.title }}</span>
              <span v-if="subtitle(track)" class="sub muted small">{{ subtitle(track) }}</span>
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
            <span class="state" :title="trackState(track, availability(track), view.activeTransfers).label">
              <UiPill :tone="trackState(track, availability(track), view.activeTransfers).tone">
                {{ trackState(track, availability(track), view.activeTransfers).label }}
              </UiPill>
            </span>
            <span class="row-actions">
              <UiButton
                v-if="!track.wanted"
                size="sm"
                icon="search"
                :busy="huntingTrack === track.position"
                @click="huntUnwanted(track.position)"
              >
                Hunt
              </UiButton>
              <UiButton
                v-else-if="picks.has(track.position) && !track.filed"
                size="sm"
                icon="download"
                :busy="downloadingTrack === track.position"
                @click="downloadRow(track)"
              >
                Download
              </UiButton>
              <UiButton
                v-else-if="availability(track) === 'below-floor' && !track.filed"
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
                class="max-shell:min-h-(--size-tap)"
                icon="search"
                :busy="searching === track.position"
                @click="search(track.position)"
              >
                Search now
              </UiButton>
              <UiMenuButton
                :label="`More actions for ${track.position} — ${track.title}`"
                :items="rowMenu(track)"
                @select="(key: string) => chooseMenu(track, key)"
                @open="(isOpen: boolean) => menuOpened(track.position, isOpen)"
              />
            </span>
          </li>
        </ul>
      </div>
    </template>
    <p v-if="searchNow.error.value" role="alert">{{ errorMessage(searchNow.error.value) }}</p>
    <p v-if="huntTrack.error.value" role="alert">{{ errorMessage(huntTrack.error.value) }}</p>
  </section>
</template>

<style scoped>
.tracklist-head-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-md);
  margin-block-end: var(--space-sm);
}

.count {
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
}

.tracklist {
  display: grid;
  gap: var(--space-md);
  container-type: inline-size;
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
  grid-template-columns: 3.5rem minmax(0, 1fr) 8rem 10rem 11rem;
  align-items: center;
  gap: var(--space-md);
}

.muted {
  color: var(--color-fg-2);
}

.small {
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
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

/* Name and detail share a line when they fit; the detail drops under the name when the column is narrow. */
.title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2xs) var(--space-sm);
  min-width: 0;
}

.sub {
  flex: none;
  white-space: nowrap;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* An unticked track steps back, but its state pill keeps full contrast. */
.rows li.is-unwanted .name {
  color: var(--color-fg-2);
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
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-xs);
  padding-inline-end: var(--space-md);
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}

/* The button stays in the tab order; focusing it reveals the cell it lives in. */
.rows li:hover .row-actions,
.rows li:focus-within .row-actions,
.rows li.is-menu-open .row-actions {
  opacity: 1;
}

/* Touch has no hover, so the row's verbs (including the … menu) stay on screen. */
@media (width < 56.25rem) {
  .row-actions {
    opacity: 1;
  }
}

/* The rows scroll inside their wrapper; the heading above them stays where the page put it. */
.tracklist-scroll {
  overflow-x: auto;
}

/* The six-column table scrolls inside the room the page gives it rather than crushing the columns. */
@container (width < 44rem) {
  .tracklist-head,
  .rows li {
    min-width: 44rem;
  }
}

/* Phone widths: the table becomes two lines per track — name and state, then quality and the row's action — instead of
   scrolling a six-column table sideways. The header labels only name columns, so they go. */
@media (width < 56.25rem) {
  .tracklist-head {
    display: none;
  }

  .tracklist-scroll {
    overflow-x: visible;
  }

  .rows li {
    grid-template-areas:
      "position title state"
      "position quality actions";
    grid-template-columns: 2.25rem minmax(0, 1fr) auto;
    align-items: center;
    min-width: 0;
    min-height: var(--size-tap);
    gap: var(--space-2xs) var(--space-sm);
    padding-block: var(--space-sm);
  }

  .position {
    grid-area: position;
    align-self: start;
  }

  .title {
    grid-area: title;
    align-self: end;
  }

  .quality {
    grid-area: quality;
    align-self: start;
  }

  .state {
    grid-area: state;
    place-self: end end;
  }

  /* Touch has no hover: the row's verb is always on screen, not waiting for a pointer. */
  .row-actions {
    grid-area: actions;
    align-self: start;
    padding-inline-end: 0;
    opacity: 1;
  }
}
</style>
