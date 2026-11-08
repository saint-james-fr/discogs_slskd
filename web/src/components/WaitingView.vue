<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from "vue";

import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import { useVirtualWindowList } from "../use-virtual-window-list.ts";
import AppIcon from "./AppIcon.vue";
import ReleaseRow from "./ReleaseRow.vue";

// Matches the band height Collection uses for virtual rows; Waiting rows omit the inline search editor.
const ROW_HEIGHT = 64;

const props = defineProps<{
  // Releases queued for search, being searched, or with candidates to pick from.
  items: ReleaseListItem[];
  notice: string | null;
  // True while a bulk download runs. Disables the bulk button.
  bulkBusy: boolean;
}>();

const emit = defineEmits<{
  review: [releaseId: number];
  remove: [releaseIds: number[]];
  downloadBest: [];
  downloadBestRelease: [releaseId: number];
  // One release whose candidates disagree, so its row opens the resolution dialog.
  resolve: [releaseId: number];
  // Searches the given releases again, for new sources. Peers come and go, so yesterday's answer is not final.
  searchAgain: [releaseIds: number[]];
}>();

type Group = {
  key: string;
  label: string;
  // One line for the whole list, shown under the tabs. No per-group header: the tab already names the group.
  hint: string;
  // "resolve" makes a row click open the resolution dialog: the only useful action for a release nobody can pick
  // for, since the ranking is exactly what cannot settle it.
  rowClick: "review" | "resolve";
  matches: (item: ReleaseListItem) => boolean;
};

// One list, always in this order: the rows Download best can send come first, then the ones it cannot. A tab filters
// the list to one group; "All" keeps the order, so the page reads the same whether or not a tab is picked.
const GROUPS: Group[] = [
  {
    key: "candidates_found",
    label: "Candidates found",
    hint: "Download best takes the top-ranked candidate of each release. Click a row to pick another source, or remove it from search.",
    rowClick: "review",
    matches: (item) =>
      item.status === "candidates_found" && !item.allCandidatesBelowFloor && !item.hasContestedCandidates,
  },
  {
    key: "candidates_low_quality",
    label: "Low quality",
    hint: "Every candidate is below your quality floor in Settings, so Download best leaves these alone. Search again looks for new sources, or pick one as a fallback.",
    rowClick: "review",
    matches: (item) => item.status === "candidates_found" && item.allCandidatesBelowFloor,
  },
  {
    key: "candidates_contested",
    label: "Needs resolution",
    hint: "The top-ranked candidate is missing files another one has, in another quality. Click a row to compare them and pick the trade-off you want.",
    rowClick: "resolve",
    matches: (item) =>
      item.status === "candidates_found" && item.hasContestedCandidates && !item.allCandidatesBelowFloor,
  },
  {
    key: "search_queued",
    label: "Queued",
    hint: "Waiting for its turn in the search queue. Removing one stops its search before it starts.",
    rowClick: "review",
    matches: (item) => item.status === "search_queued",
  },
  {
    key: "searching",
    label: "Searching",
    hint: "Asking peers on the network. Removing one stops its search.",
    rowClick: "review",
    matches: (item) => item.status === "searching",
  },
];

// The group a row belongs to. Every item is in exactly one, so the counts add up to the list length.
const groupIndexByRelease = computed(() => {
  const byRelease = new Map<number, number>();
  for (const item of props.items) {
    const index = GROUPS.findIndex((group) => group.matches(item));
    if (index !== -1) byRelease.set(item.releaseId, index);
  }
  return byRelease;
});

const countsByGroup = computed(() => {
  const counts = GROUPS.map(() => 0);
  for (const index of groupIndexByRelease.value.values()) counts[index] = (counts[index] ?? 0) + 1;
  return counts;
});

const ALL_KEY = "all";
const activeKey = ref<string>(ALL_KEY);
const activeGroup = computed(() => GROUPS.find((group) => group.key === activeKey.value) ?? null);
// A group that emptied out after a refresh falls back to All rather than showing an empty page.
watch(countsByGroup, (counts) => {
  const index = GROUPS.findIndex((group) => group.key === activeKey.value);
  if (index !== -1 && counts[index] === 0) activeKey.value = ALL_KEY;
});

// Sorted by group, then by the order the server sent (artist). Array.prototype.sort is stable, so within a group the
// artist order survives untouched.
const visibleItems = computed(() => {
  const selectedIndex = GROUPS.findIndex((group) => group.key === activeKey.value);
  return props.items
    .filter((item) => selectedIndex === -1 || groupIndexByRelease.value.get(item.releaseId) === selectedIndex)
    .sort(
      (a, b) =>
        (groupIndexByRelease.value.get(a.releaseId) ?? GROUPS.length) -
        (groupIndexByRelease.value.get(b.releaseId) ?? GROUPS.length),
    );
});

const waitingList = useTemplateRef<HTMLUListElement>("waitingList");
const { slice: visibleSlice, totalHeight: listHeight, rowOffset } = useVirtualWindowList(visibleItems, waitingList, {
  itemHeight: ROW_HEIGHT,
});

const virtualRowStyle = (topPx: number): Record<string, string> => ({
  position: "absolute",
  top: `${topPx}px`,
  left: "0",
  right: "0",
});

// Per-row behaviour follows the row's own group, not the tab: "All" mixes both.
const rowClickOf = (item: ReleaseListItem): "review" | "resolve" =>
  GROUPS[groupIndexByRelease.value.get(item.releaseId) ?? 0]?.rowClick ?? "review";

// Download best sends every plain candidate at once, whatever the tab shows. It is offered while any exist.
const hasDownloadable = computed(() => (countsByGroup.value[0] ?? 0) > 0);

// Releases whose only sources are below the floor. They can never be sent, but a new search may find better sources,
// so they are searchable again from here.
const isLowQuality = (item: ReleaseListItem): boolean =>
  item.status === "candidates_found" && item.allCandidatesBelowFloor;

// The low-quality rows the current tab shows: the tab is the selection, so no checkbox is needed to re-search them all.
const lowQualityVisible = computed(() => visibleItems.value.filter(isLowQuality));

const hasSelectable = computed(() =>
  visibleItems.value.some((item) => item.status === "search_queued" || item.status === "searching" || isLowQuality(item)),
);

const selected = ref<Set<number>>(new Set());
const selectedCount = computed(() => selected.value.size);
// Only the low-quality rows of the selection can be searched again. A queued row is already searched.
const selectedLowQuality = computed(() =>
  props.items.filter((item) => selected.value.has(item.releaseId) && isLowQuality(item)),
);

// Which rows carry a checkbox: the search queue, and the low-quality rows a re-search can reach.
const isSelectable = (item: ReleaseListItem): boolean =>
  item.status === "search_queued" || item.status === "searching" || isLowQuality(item);

// Drops releases that left the list or moved to a non-selectable group, for example after they were removed from search.
watch(
  () => props.items,
  (items) => {
    const listed = new Set(items.filter(isSelectable).map((item) => item.releaseId));
    selected.value = new Set([...selected.value].filter((releaseId) => listed.has(releaseId)));
  },
);

const toggle = (releaseId: number): void => {
  const next = new Set(selected.value);
  if (next.has(releaseId)) {
    next.delete(releaseId);
  } else {
    next.add(releaseId);
  }
  selected.value = next;
};

const selectAll = (items: ReleaseListItem[]): void => {
  selected.value = new Set([...selected.value, ...items.map((item) => item.releaseId)]);
};

const clearSelection = (): void => {
  selected.value = new Set();
};

const removeSelected = (): void => {
  if (selectedCount.value === 0) return;
  emit("remove", [...selected.value]);
};
</script>

<template>
  <section class="waiting">
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <div class="filter-panel">
      <div class="filter-row">
        <span id="waiting-filter" class="filter-label">Group</span>
        <nav class="tabs" aria-labelledby="waiting-filter">
          <button
            type="button"
            :class="{ active: activeKey === ALL_KEY }"
            :aria-pressed="activeKey === ALL_KEY"
            @click="activeKey = ALL_KEY"
          >
            All <span class="count">{{ items.length }}</span>
          </button>
          <template v-for="(group, index) in GROUPS" :key="group.key">
            <button
              v-if="(countsByGroup[index] ?? 0) > 0"
              type="button"
              :class="{ active: activeKey === group.key }"
              :aria-pressed="activeKey === group.key"
              @click="activeKey = group.key"
            >
              {{ group.label }} <span class="count">{{ countsByGroup[index] }}</span>
            </button>
          </template>
        </nav>
      </div>
    </div>

    <div class="list-head">
      <p class="hint">{{ activeGroup?.hint ?? "Everything still to act on, the rows Download best can send first." }}</p>
      <div class="list-actions">
        <button
          v-if="hasDownloadable && activeGroup?.key !== 'candidates_low_quality' && activeGroup?.key !== 'candidates_contested'"
          type="button"
          class="primary"
          :disabled="bulkBusy"
          @click="emit('downloadBest')"
        >
          <AppIcon name="download" />
          Download best candidates
        </button>
        <!-- The tab is the selection: every row here only has below-floor sources, so searching them all again is one click. -->
        <button
          v-if="lowQualityVisible.length > 0"
          type="button"
          class="primary"
          :disabled="bulkBusy"
          @click="emit('searchAgain', lowQualityVisible.map((item) => item.releaseId))"
        >
          <AppIcon name="refresh" />
          Search again low quality ({{ lowQualityVisible.length }})
        </button>
        <button v-if="hasSelectable" type="button" class="link" @click="selectAll(visibleItems.filter(isSelectable))">
          Select all
        </button>
      </div>
    </div>

    <ul
      v-if="visibleItems.length > 0"
      ref="waitingList"
      class="releases virtual-list"
      :style="{ height: `${listHeight}px` }"
    >
      <ReleaseRow
        v-for="entry in visibleSlice"
        :key="entry.data.releaseId"
        :style="virtualRowStyle(rowOffset(entry.index))"
        :item="entry.data"
        :selectable="isSelectable(entry.data)"
        :selected="selected.has(entry.data.releaseId)"
        :search-busy="false"
        :removable="true"
        :review-on-row-click="true"
        :best-candidate-action="true"
        :download-busy="bulkBusy"
        @toggle="toggle(entry.data.releaseId)"
        @review="
          rowClickOf(entry.data) === 'resolve' ? emit('resolve', entry.data.releaseId) : emit('review', entry.data.releaseId)
        "
        @remove="emit('remove', [entry.data.releaseId])"
        @download-best="emit('downloadBestRelease', entry.data.releaseId)"
        @resolve="emit('resolve', entry.data.releaseId)"
      />
    </ul>
    <p v-else class="muted empty">Nothing here.</p>

    <div v-if="selectedCount > 0" class="selection-bar" role="region" aria-label="Selected releases">
      <span class="selection-count">{{ selectedCount }} selected</span>
      <button type="button" @click="clearSelection">
        <AppIcon name="x" />
        Clear
      </button>
      <button
        v-if="selectedLowQuality.length > 0"
        type="button"
        class="primary"
        :disabled="bulkBusy"
        @click="emit('searchAgain', selectedLowQuality.map((item) => item.releaseId))"
      >
        <AppIcon name="refresh" />
        Search again low quality ({{ selectedLowQuality.length }})
      </button>
      <button type="button" class="danger" @click="removeSelected">
        <AppIcon name="minus-circle" />
        Remove from search
      </button>
    </div>
  </section>
</template>

<style scoped>
.empty {
  margin: 10px 0 0;
  font-size: 13px;
}
.muted {
  color: var(--muted);
}
</style>
