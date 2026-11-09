<script setup lang="ts">
import { computed, ref } from "vue";

import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import { formatDuration, formatSpeed } from "../format.ts";
import AppIcon from "./AppIcon.vue";
import ManualSearchForm from "./ManualSearchForm.vue";
import MovesOnCountdown from "./MovesOnCountdown.vue";
import StatusPill from "./StatusPill.vue";

const props = defineProps<{
  item: ReleaseListItem;
  // Checkboxes exist only in the Collection view.
  selectable: boolean;
  selected: boolean;
  // True while a batch runs or starts. Disables the per-row Search button.
  searchBusy: boolean;
  // Shows a Remove button that takes the release out of the search. Only the Waiting view uses it.
  removable?: boolean;
  // Shows a Cancel download button for a release that is queued or downloading. Only the Downloads view uses it.
  cancelable?: boolean;
  // A row without a checkbox opens its candidates panel when clicked. Only the Waiting view uses it.
  reviewOnRowClick?: boolean;
  // Shows a Download best candidate button on a row waiting with candidates. Only the Waiting view uses it.
  bestCandidateAction?: boolean;
  // True while a bulk download runs. Disables the Download best candidate button.
  downloadBusy?: boolean;
}>();

const emit = defineEmits<{
  toggle: [];
  search: [];
  // Searches again with the terms the user typed.
  manualSearch: [query: string];
  review: [];
  openFolder: [];
  remove: [];
  cancelDownload: [];
  downloadBest: [];
  // The candidates disagree on quality and completeness, so the row opens the resolution dialog instead of sending.
  resolve: [];
}>();

const isEditing = ref(false);

// Covers in the list. On by choice; flip to false to drop them without touching the markup.
const SHOW_ROW_THUMBS = true;

// Discogs genres on the row line: the first two, then "+N". Empty until the release has been enriched.
const GENRE_PREVIEW = 2;
const genreText = computed(() => {
  const { genres } = props.item;
  if (genres.length === 0) return "";
  const shown = genres.slice(0, GENRE_PREVIEW).join(" · ");
  const extra = genres.length - GENRE_PREVIEW;
  return extra > 0 ? `${shown} +${extra}` : shown;
});

// Selectable rows select through their checkbox, so a click on them does nothing here.
const onRowClick = (): void => {
  if (props.selectable || !props.reviewOnRowClick) return;
  emit("review");
};

const percent = computed(() => {
  const progress = props.item.progress;
  if (progress === null || progress.bytesTotal === 0) return 0;
  return Math.floor((progress.bytesDone / progress.bytesTotal) * 100);
});

// "3 of 12 files · 25% · 1.2 MB/s · about 4 min left". Empty when the release is not transferring.
const transferLine = computed(() => {
  const progress = props.item.progress;
  if (progress === null) return "";
  if (props.item.status === "queued") return `${progress.filesTotal} files waiting for the peer`;
  if (props.item.status !== "downloading") return "";

  const parts = [`${progress.filesDone} of ${progress.filesTotal} files`, `${percent.value}%`];
  parts.push(progress.speedBps > 0 ? formatSpeed(progress.speedBps) : "starting…");
  if (progress.etaSeconds !== null) parts.push(`about ${formatDuration(progress.etaSeconds)} left`);
  return parts.join(" · ");
});
</script>

<template>
  <li class="release" :class="{ 'is-selected': selected }">
    <!-- A label only when the row is selectable: a label on a row without a checkbox would forward clicks to its first button. -->
    <component
      :is="selectable ? 'label' : 'div'"
      class="row"
      :class="{ readonly: !selectable, 'opens-review': !selectable && reviewOnRowClick }"
      :data-review-trigger="reviewOnRowClick || undefined"
      @click="onRowClick"
    >
      <input v-if="selectable" type="checkbox" :checked="selected" @change="emit('toggle')" />
      <!-- Always rendered so the grid keeps its cover column, art or not. -->
      <span v-if="SHOW_ROW_THUMBS" class="thumb-cell">
        <img
          v-if="item.thumbUrl !== null"
          class="thumb"
          :src="item.thumbUrl"
          alt=""
          loading="lazy"
          @error="($event.target as HTMLImageElement).style.visibility = 'hidden'"
        />
      </span>
      <span class="main">
        <strong>{{ item.artist }}</strong> — {{ item.title }}
        <span class="meta">
          {{ item.catalogNumber }}
          <template v-if="item.label"> · {{ item.label }}</template>
          <template v-if="item.format"> · {{ item.format }}</template>
          <template v-if="item.releasedYear"> · {{ item.releasedYear }}</template>
        </span>
        <span v-if="genreText" class="genres">{{ genreText }}</span>
        <span v-if="transferLine" class="transfer">
          <progress v-if="item.status === 'downloading'" class="bar" :value="percent" max="100" />
          {{ transferLine }}
          <template v-if="item.movesOn"> · <MovesOnCountdown :moves-on="item.movesOn" /></template>
        </span>
      </span>
      <!-- Three fixed slots, always rendered, so every row lines up whatever buttons it shows. -->
      <span class="side">
        <span class="slot slot-status">
          <button
            v-if="item.status === 'downloaded' && item.libraryPath"
            type="button"
            class="status-link"
            :aria-label="`Open folder for ${item.artist} ${item.title}`"
            title="Open folder"
            @click.prevent.stop="emit('openFolder')"
          >
            <StatusPill :status="item.status" />
            <AppIcon name="link" />
          </button>
          <StatusPill
            v-else
            :status="item.status"
            :alert="item.allCandidatesBelowFloor || item.hasContestedCandidates"
            :alert-note="
              item.allCandidatesBelowFloor
                ? 'The best candidate is below your quality floor.'
                : 'Candidates disagree on quality and completeness: pick one by hand.'
            "
          />
        </span>
        <span class="slot slot-action">
          <button
            v-if="bestCandidateAction && item.status === 'candidates_found'"
            type="button"
            class="primary compact icon-only"
            :aria-label="`Download best candidate of ${item.artist} ${item.title}`"
            :title="
              item.hasContestedCandidates
                ? 'Candidates disagree on quality and completeness: pick one'
                : 'Download best candidate'
            "
            :disabled="downloadBusy || !item.hasCandidates"
            @click.prevent.stop="item.hasContestedCandidates ? emit('resolve') : emit('downloadBest')"
          >
            <AppIcon name="download" />
          </button>
          <button
            v-if="item.status === 'not_searched'"
            type="button"
            class="primary compact"
            :aria-label="`Search ${item.artist} ${item.title}`"
            :disabled="searchBusy"
            @click.prevent.stop="emit('search')"
          >
            <AppIcon name="search" />
            Search
          </button>
          <button
            v-else-if="item.status === 'no_good_match'"
            type="button"
            class="primary compact"
            :aria-expanded="isEditing"
            :aria-label="`Search again ${item.artist} ${item.title}`"
            :disabled="searchBusy"
            @click.prevent.stop="isEditing = !isEditing"
          >
            <AppIcon name="refresh" />
            Search again
          </button>
          <button
            v-else-if="removable"
            type="button"
            class="danger compact icon-only"
            :aria-label="`Remove ${item.artist} ${item.title} from search`"
            title="Remove from search"
            @click.prevent.stop="emit('remove')"
          >
            <AppIcon name="minus-circle" />
          </button>
          <button
            v-else-if="cancelable && (item.status === 'queued' || item.status === 'downloading')"
            type="button"
            class="danger compact"
            :aria-label="`Cancel download of ${item.artist} ${item.title}`"
            @click.prevent.stop="emit('cancelDownload')"
          >
            <AppIcon name="x" />
            Cancel download
          </button>
        </span>
        <span class="slot slot-review">
          <button
            type="button"
            class="compact icon-only"
            data-review-trigger
            :aria-label="`Choose a candidate for ${item.artist} ${item.title}`"
            title="Choose a candidate"
            :disabled="!item.hasCandidates"
            @click.prevent.stop="emit('review')"
          >
            <AppIcon name="list" />
          </button>
        </span>
      </span>
    </component>
    <div v-if="isEditing && item.status === 'no_good_match'" class="editor">
      <ManualSearchForm
        :initial-query="item.lastSearchQuery ?? ''"
        :busy="searchBusy"
        @submit="(query) => emit('manualSearch', query)"
        @cancel="isEditing = false"
      />
    </div>
  </li>
</template>

<style scoped>
.release {
  border-bottom: 1px solid var(--border);
  transition: background-color 0.12s ease;
}
.release:hover {
  background: var(--hover);
}
.release.is-selected {
  background: #f3f8ff;
}
.row {
  display: grid;
  /* checkbox · cover · main · side. The cover track is fixed, so a row without artwork lines up. */
  grid-template-columns: 24px 40px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 8px 4px;
  font-size: 14px;
  cursor: pointer;
}
.row.readonly {
  grid-template-columns: 40px minmax(0, 1fr) auto;
  cursor: default;
}
/* A row without artwork still occupies the cover cell, so text never jumps between rows. */
.thumb-cell {
  display: block;
  width: 40px;
  height: 40px;
}
.thumb {
  display: block;
  width: 40px;
  height: 40px;
  object-fit: cover;
  border-radius: 3px;
  border: 1px solid var(--border);
  background: var(--hover);
}
.row.opens-review {
  cursor: pointer;
}
.icon-only {
  width: 28px;
  padding: 2px 0;
}
.editor {
  padding: 0 4px 10px 38px;
}
.main {
  min-width: 0;
}
.main .meta {
  display: block;
  color: var(--muted);
  font-size: 12px;
}
.main .genres {
  display: block;
  margin-top: 2px;
  color: var(--accent-text);
  font-size: 12px;
}
.transfer {
  display: block;
  margin-top: 4px;
  color: var(--muted);
  font-size: 12px;
}
.transfer progress {
  margin-bottom: 3px;
}
/* Fixed widths keep the status, folder, action and review columns in the same place on every row. */
.side {
  display: grid;
  grid-template-columns: 160px 160px 28px;
  align-items: center;
  gap: 8px;
}
.slot {
  display: flex;
  align-items: center;
  min-width: 0;
}
.slot-status {
  justify-content: flex-start;
}
.slot-action,
.slot-review {
  justify-content: flex-end;
}
/* Same 8px between every icon: download and remove here, and the list icon through the grid gap. */
.slot-action {
  gap: 8px;
}
/* The Downloaded pill doubles as a link to the release folder. */
.status-link {
  padding: 0;
  border: none;
  background: none;
  color: var(--link);
}
.status-link:hover {
  background: none;
  text-decoration: underline;
}
</style>
