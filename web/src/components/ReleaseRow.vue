<script setup lang="ts">
import { onClickOutside, useElementBounding, useEventListener, useMediaQuery } from "@vueuse/core";
import { computed, inject, ref, useAttrs } from "vue";

defineOptions({ inheritAttrs: false });

import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import { formatDuration, formatSpeed } from "../format.ts";
import AppIcon from "./AppIcon.vue";
import ManualSearchForm from "./ManualSearchForm.vue";
import MovesOnCountdown from "./MovesOnCountdown.vue";
import {
  actionEligibilityKey,
  eligibilityForItem,
  rowKindToAction,
} from "../composables/action-eligibility-context.ts";

// Virtual rows share one height on wide layouts; an inline editor would be clipped or overlap the next row.
const DESKTOP_VIRTUAL_QUERY = "(min-width: 641px)";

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
  /** Replaces the row's own action (Incomplete tracklist offers "Add to Incomplete tracklist" on rows not on the list yet). */
  overrideActionLabel?: string;
  overrideActionDisabled?: boolean;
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
  overrideAction: [];
}>();

const attrs = useAttrs();
const eligibilitySurface = inject(actionEligibilityKey, null);

const isEditing = ref(false);
const releaseRef = ref<HTMLElement | null>(null);
const editorRef = ref<HTMLElement | null>(null);
const isDesktopVirtual = useMediaQuery(DESKTOP_VIRTUAL_QUERY);
const rowBounds = useElementBounding(releaseRef, { windowScroll: true, windowResize: true });
const SHOW_ROW_THUMBS = true;

const showSearchEditor = computed(
  () => isEditing.value && (props.item.status === "no_good_match" || props.item.next.kind === "fix_terms"),
);
const floatSearchEditor = computed(() => isDesktopVirtual.value && showSearchEditor.value);
const inlineSearchEditor = computed(() => !isDesktopVirtual.value && showSearchEditor.value);

const floatedEditorStyle = computed((): Record<string, string> => {
  const pad = 8;
  const width = Math.min(Math.max(rowBounds.width.value, 280), 520);
  let left = rowBounds.left.value;
  if (typeof window !== "undefined") {
    left = Math.min(left, window.innerWidth - width - pad);
    left = Math.max(pad, left);
  }
  return {
    top: `${rowBounds.bottom.value + 4}px`,
    left: `${left}px`,
    width: `${width}px`,
  };
});

onClickOutside(
  editorRef,
  () => {
    if (floatSearchEditor.value) isEditing.value = false;
  },
  { ignore: [releaseRef] },
);
useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (event.key === "Escape" && floatSearchEditor.value) isEditing.value = false;
});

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

const trackPercent = computed(() => {
  const progress = props.item.progress;
  if (progress === null || progress.filesTotal === 0) return 0;
  return Math.floor((progress.filesDone / progress.filesTotal) * 100);
});

const bytePercent = computed(() => {
  const progress = props.item.progress;
  if (progress === null || progress.bytesTotal === 0) return null;
  return Math.floor((progress.bytesDone / progress.bytesTotal) * 100);
});

// Bytes when slskd is reporting them; otherwise finished tracks so the bar matches "2 of 7 tracks".
const barPercent = computed(() => bytePercent.value ?? trackPercent.value);

const showTransferProgress = computed(() => {
  const { progress, status } = props.item;
  if (progress === null) return false;
  if (status !== "downloading" && status !== "queued") return false;
  return progress.filesTotal > 0 || progress.bytesTotal > 0;
});

const transferDetail = computed(() => {
  const { next, progress, movesOn, status } = props.item;
  if (progress === null) return next.detail;

  if (status === "queued") {
    const n = progress.filesTotal;
    const waiting =
      n > 0 ? `${n} ${n === 1 ? "track" : "tracks"} waiting for the peer` : "Waiting for the peer";
    return waiting;
  }

  if (status === "downloading") {
    const parts: string[] = [];
    if (progress.filesTotal > 0) {
      parts.push(
        `${progress.filesDone} of ${progress.filesTotal} ${progress.filesTotal === 1 ? "track" : "tracks"}`,
      );
    }
    if (bytePercent.value !== null) parts.push(`${bytePercent.value}%`);
    parts.push(progress.speedBps > 0 ? formatSpeed(progress.speedBps) : "starting…");
    if (progress.etaSeconds !== null) parts.push(`about ${formatDuration(progress.etaSeconds)} left`);
    let line = parts.join(" · ");
    if (movesOn !== null) line += " · trying another source soon";
    return line;
  }

  return next.detail;
});

const showAction = computed(() => props.item.next.label !== "");

// Only a stopped release carries a cause worth two lines. Progress lines ("2 of 8 tracks · 26% · 121 KB/s") are
// short and must stay one line, and anything else has no reason to grow the row.
const isStopped = computed(() => props.item.status === "failed");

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

const actionEligibility = computed(() => {
  const action = rowKindToAction(props.item.next.kind);
  if (action === null || eligibilitySurface === null) return null;
  return eligibilityForItem(props.item, action, eligibilitySurface.value);
});

const manualSearchBlocked = computed(() => {
  if (eligibilitySurface !== null) {
    const result = eligibilityForItem(props.item, "manual_hunt", eligibilitySurface.value);
    if (!result.allowed) return true;
  }
  return props.searchBusy;
});

const actionDisabled = computed(() => {
  if (actionEligibility.value !== null) return !actionEligibility.value.allowed;
  const { kind } = props.item.next;
  if (kind === "hunt" || kind === "hunt_again" || kind === "fix_terms") return props.searchBusy;
  if (kind === "take_copy" || kind === "take_anyway" || kind === "compare") {
    return props.downloadBusy || !props.item.hasCandidates;
  }
  return false;
});

const actionBlockReason = computed(() => actionEligibility.value?.reason ?? null);
</script>

<template>
  <li ref="releaseRef" v-bind="attrs" class="release" :class="{ 'is-selected': selected }">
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
        <span class="rec-meta" :title="discogsLine">{{ discogsLine }}</span>
        <!-- Wanted, with the date Discogs recorded. Shown in both scopes: a record you own and still want is a
             normal thing to see, and hiding the marker there would make the two lists look unrelated. -->
        <span
          v-if="item.wantlistAddedAt !== null"
          class="rec-wanted"
          :title="`On your Discogs wantlist since ${item.wantlistAddedAt.slice(0, 10)}`"
        >
          <AppIcon name="bookmark" />
          Wanted
        </span>
      </span>

      <span class="state">
        <span class="state-head">
          <span class="state-dot" :class="item.next.tone" aria-hidden="true" />
          <span class="state-text">{{ item.next.headline }}</span>
        </span>
        <span
          v-if="transferDetail"
          class="state-detail"
          :class="{ 'is-cause': isStopped }"
          :title="transferDetail"
        >{{ transferDetail }}</span>
        <progress
          v-if="showTransferProgress"
          class="bar transfer-bar"
          :value="barPercent"
          max="100"
          :aria-valuenow="barPercent"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-label="`Transfer ${barPercent}% complete`"
        />
      </span>

      <span class="act">
        <button
          v-if="overrideActionLabel"
          type="button"
          class="primary compact btn-text"
          :disabled="overrideActionDisabled"
          @click.prevent.stop="emit('overrideAction')"
        >
          {{ overrideActionLabel }}
        </button>
        <button
          v-else-if="showAction && (bestCandidateAction || removable || cancelable || selectable || item.status === 'not_searched' || item.status === 'failed' || item.status === 'no_good_match' || item.status === 'downloaded' || item.next.kind === 'review')"
          type="button"
          :class="actionButtonClass"
          :disabled="actionDisabled"
          :title="actionBlockReason ?? undefined"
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
    <div v-if="inlineSearchEditor" class="editor">
      <ManualSearchForm
        :initial-query="item.lastSearchQuery ?? ''"
        :busy="manualSearchBlocked"
        @submit="(query) => emit('manualSearch', query)"
        @cancel="isEditing = false"
      />
    </div>
  </li>
  <Teleport to="body">
    <div
      v-if="floatSearchEditor"
      ref="editorRef"
      class="search-editor-popover"
      :style="floatedEditorStyle"
      role="dialog"
      aria-modal="true"
      :aria-label="`Edit search for ${item.artist} — ${item.title}`"
    >
      <p class="search-editor-heading muted">{{ item.artist }} — {{ item.title }}</p>
      <ManualSearchForm
        :initial-query="item.lastSearchQuery ?? ''"
        :busy="manualSearchBlocked"
        @submit="(query) => emit('manualSearch', query)"
        @cancel="isEditing = false"
      />
    </div>
  </Teleport>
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
.search-editor-popover {
  position: fixed;
  z-index: 50;
  padding: 10px 12px 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md, 8px);
  background: var(--panel);
  box-shadow: var(--shadow-popover, 0 8px 24px rgb(0 0 0 / 18%));
}
.search-editor-heading {
  margin: 0 0 6px;
  font-size: 12px;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.transfer-bar {
  margin-top: 5px;
  width: 100%;
  min-width: 0;
}
</style>
