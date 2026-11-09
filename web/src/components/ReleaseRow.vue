<script setup lang="ts">
import { computed, ref } from "vue";

import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import { formatDuration, formatSpeed } from "../format.ts";
import ManualSearchForm from "./ManualSearchForm.vue";
import MovesOnCountdown from "./MovesOnCountdown.vue";

const props = defineProps<{
  item: ReleaseListItem;
  selectable: boolean;
  selected: boolean;
  searchBusy: boolean;
  removable?: boolean;
  cancelable?: boolean;
  reviewOnRowClick?: boolean;
  bestCandidateAction?: boolean;
  downloadBusy?: boolean;
  compact?: boolean;
}>();

const emit = defineEmits<{
  toggle: [];
  search: [];
  manualSearch: [query: string];
  review: [];
  openFolder: [];
  remove: [];
  cancelDownload: [];
  downloadBest: [];
  resolve: [];
  retry: [];
}>();

const isEditing = ref(false);
const SHOW_ROW_THUMBS = true;

const onThumbDragStart = (event: DragEvent): void => {
  const transfer = event.dataTransfer;
  if (transfer === null) return;
  const { artist, title, thumbUrl } = props.item;
  transfer.setData("text/plain", `${artist} — ${title}`);
  transfer.effectAllowed = "copy";
  if (thumbUrl !== null) {
    const img = event.target as HTMLImageElement;
    if (img.complete) transfer.setDragImage(img, img.width / 2, img.height / 2);
  }
};

const onRowClick = (): void => {
  if (props.selectable || !props.reviewOnRowClick) return;
  emit("review");
};

// A selectable row is a <label>, so a click anywhere in it ticks the checkbox. The release name is the exception:
// it opens the release, which is what every list that says "open a row" is pointing at. Without it those lists
// have no way in at all.
const onTitleClick = (event: MouseEvent): void => {
  if (!props.selectable || props.reviewOnRowClick !== true) return;
  event.preventDefault();
  event.stopPropagation();
  emit("review");
};

const percent = computed(() => {
  const progress = props.item.progress;
  if (progress === null || progress.bytesTotal === 0) return 0;
  return Math.floor((progress.bytesDone / progress.bytesTotal) * 100);
});

const showTransferProgress = computed(() => {
  const { progress, status } = props.item;
  if (progress === null || progress.bytesTotal === 0) return false;
  return status === "downloading" || status === "queued";
});

const transferDetail = computed(() => {
  const { next, progress, movesOn, status } = props.item;
  if (next.detail !== "") return next.detail;
  if (progress === null) return "";
  if (status === "queued") return `${progress.filesTotal} files waiting for the peer`;
  if (status !== "downloading") return "";
  const parts = [`${progress.filesDone} of ${progress.filesTotal} files`, `${percent.value}%`];
  parts.push(progress.speedBps > 0 ? formatSpeed(progress.speedBps) : "starting…");
  if (progress.etaSeconds !== null) parts.push(`about ${formatDuration(progress.etaSeconds)} left`);
  let line = parts.join(" · ");
  if (movesOn !== null) line += " · trying another source soon";
  return line;
});

const showAction = computed(() => props.item.next.label !== "");

const discogsLine = computed(() =>
  [props.item.catalogNumber, props.item.label, props.item.format, props.item.releasedYear]
    .filter((part) => part !== null && part !== "")
    .join(" · "),
);

const onPrimaryAction = (): void => {
  const { kind } = props.item.next;
  switch (kind) {
    case "take_copy":
      emit("downloadBest");
      break;
    case "compare":
      emit("resolve");
      break;
    case "take_anyway":
      emit("downloadBest");
      break;
    case "hunt_again":
      isEditing.value = !isEditing.value;
      break;
    case "hunt":
      emit("search");
      break;
    case "call_off":
      emit("remove");
      break;
    case "cancel":
      emit("cancelDownload");
      break;
    case "try_peer":
      emit("retry");
      break;
    case "fix_terms":
      isEditing.value = !isEditing.value;
      break;
    case "open_folder":
      emit("openFolder");
      break;
    case "review":
      emit("review");
      break;
    default:
      break;
  }
};

const PRIMARY_ACTION_KINDS = new Set([
  "hunt",
  "take_copy",
  "take_anyway",
  "compare",
  "try_peer",
]);

const actionButtonClass = computed(() =>
  PRIMARY_ACTION_KINDS.has(props.item.next.kind) ? "primary compact btn-text" : "compact btn-text",
);

const actionDisabled = computed(() => {
  const { kind, status } = { kind: props.item.next.kind, status: props.item.status };
  if (kind === "hunt" || kind === "hunt_again" || kind === "fix_terms") return props.searchBusy;
  if (kind === "take_copy" || kind === "take_anyway" || kind === "compare") {
    return props.downloadBusy || !props.item.hasCandidates;
  }
  return false;
});
</script>

<template>
  <li class="release" :class="{ 'is-selected': selected }">
    <component
      :is="selectable ? 'label' : 'div'"
      class="release-grid"
      :class="{ compact, readonly: !selectable, 'opens-review': !selectable && reviewOnRowClick }"
      :data-review-trigger="reviewOnRowClick || undefined"
      @click="onRowClick"
    >
      <!-- The label wraps the whole row, so without a name of its own the box is read out as every word in it. -->
      <input
        v-if="selectable"
        type="checkbox"
        :name="`release-select-${item.releaseId}`"
        :checked="selected"
        :aria-label="`Select ${item.artist} — ${item.title}`"
        @change="emit('toggle')"
      />
      <span v-else class="check-pad" aria-hidden="true" />

      <span v-if="SHOW_ROW_THUMBS" class="thumb-cell">
        <img
          v-if="item.thumbUrl !== null"
          class="thumb"
          :src="item.thumbUrl"
          alt=""
          draggable="true"
          loading="lazy"
          @dragstart="onThumbDragStart"
          @error="($event.target as HTMLImageElement).style.visibility = 'hidden'"
        />
      </span>

      <span class="rec" :class="{ 'opens-review': selectable && reviewOnRowClick }" @click="onTitleClick">
        <span class="rec-title" :title="`${item.artist} — ${item.title}`"><strong>{{ item.artist }}</strong> — {{ item.title }}</span>
        <span v-if="discogsLine" class="rec-meta" :title="discogsLine">{{ discogsLine }}</span>
      </span>

      <span class="state">
        <span class="state-head">
          <span class="state-dot" :class="item.next.tone" aria-hidden="true" />
          <span class="state-text">{{ item.next.headline }}</span>
        </span>
        <span v-if="transferDetail" class="state-detail" :title="transferDetail">{{ transferDetail }}</span>
        <span v-else-if="item.next.detail" class="state-detail" :title="item.next.detail">{{ item.next.detail }}</span>
        <progress
          v-if="showTransferProgress"
          class="bar transfer-bar"
          :value="percent"
          max="100"
          :aria-label="`${percent}% downloaded`"
        />
      </span>

      <span class="act">
        <button
          v-if="showAction && (bestCandidateAction || removable || cancelable || selectable || item.status === 'not_searched' || item.status === 'failed' || item.status === 'no_good_match' || item.status === 'downloaded' || item.next.kind === 'review')"
          type="button"
          :class="actionButtonClass"
          :disabled="actionDisabled"
          @click.prevent.stop="onPrimaryAction"
        >
          {{ item.next.label }}
        </button>
        <button
          v-else-if="item.hasCandidates && item.next.kind !== 'compare'"
          type="button"
          class="compact btn-text"
          @click.prevent.stop="emit('review')"
        >
          Pick a source
        </button>
      </span>
    </component>
    <div v-if="isEditing && (item.status === 'no_good_match' || item.next.kind === 'fix_terms')" class="editor">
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
  transition: background-color var(--duration-fast) var(--ease-out);
}
@media (hover: hover) and (pointer: fine) {
  .release:hover {
    background: var(--surface-hover);
  }
}
.release.is-selected {
  background: var(--accent-soft);
}
.release-grid {
  cursor: pointer;
  font-size: 13px;
}
.release-grid.readonly {
  cursor: default;
}
.release-grid.opens-review {
  cursor: pointer;
}
/* The one part of a selectable row that opens the release instead of ticking it. Underlining on hover is what
   says so, since nothing else in the row behaves this way. */
.rec.opens-review {
  cursor: pointer;
}
@media (hover: hover) and (pointer: fine) {
  .rec.opens-review:hover .rec-title {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
}
.check-pad {
  width: 1px;
}
/* A release without cover art still fills its slot. Left empty the cell reads as a rendering fault, so the gap is
   drawn on purpose: the same square the art would occupy, with a disc mark in it. */
.thumb-cell {
  position: relative;
  display: block;
  width: var(--col-cover, 36px);
  height: var(--col-cover, 36px);
  border-radius: var(--r-sm, 5px);
  background: var(--panel-2);
  box-shadow: inset 0 0 0 0.5px var(--hairline-strong);
}
.thumb-cell::after {
  content: "";
  position: absolute;
  inset: 0;
  width: 32%;
  height: 32%;
  margin: auto;
  border: 1px solid var(--fg-3);
  border-radius: 50%;
  opacity: 0.4;
}
.thumb {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: var(--r-sm, 5px);
  border: 0.5px solid var(--hairline-strong);
  background: var(--panel-2);
  cursor: grab;
}

.thumb:active {
  cursor: grabbing;
}
.editor {
  padding: 0 6px 10px calc(var(--col-check, 26px) + var(--col-cover, 36px) + 16px);
}
.transfer-bar {
  margin-top: 4px;
  max-width: 220px;
}
</style>
