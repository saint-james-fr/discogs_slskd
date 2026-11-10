<script setup lang="ts">
import { computed, inject, ref, useTemplateRef, watch } from "vue";

import type { HuntQueueCounts, ReleaseListItem, SortKey } from "../../../src/releases/list-releases.ts";
import type { SortOption } from "../list-sort.ts";
import SortSelect from "./SortSelect.vue";
import type { IconName } from "../icons.ts";
import type { StatusTone } from "../status-labels.ts";
import { useVirtualWindowList } from "../use-virtual-window-list.ts";
import { useListDensity } from "../use-list-density.ts";
import AppIcon from "./AppIcon.vue";
import ListActionBar from "./ListActionBar.vue";
import ReleaseRow from "./ReleaseRow.vue";
import {
  actionEligibilityKey,
  laneActionLabel,
  partitionWithSurface,
} from "../composables/action-eligibility-context.ts";

const { listCompact, listRowHeight } = useListDensity();

const props = defineProps<{
  // Releases queued for search, being searched, or with candidates to pick from.
  items: ReleaseListItem[];
  // Server totals for Ready / Queued / Searching — matches the Search queue badge.
  groupCounts?: HuntQueueCounts;
  notice: string | null;
  // False until the first response lands. Without it the queue paints "Queue is clear" for a frame on every cold
  // load, contradicting its own sidebar badge.
  loaded: boolean;
  sort: SortKey;
  sortOptions: SortOption[];
}>();

const emit = defineEmits<{
  sort: [sort: SortKey];
  review: [releaseId: number];
  remove: [releaseIds: number[]];
  downloadBest: [releaseIds: number[]];
  downloadBestRelease: [releaseId: number];
  // One release whose candidates disagree, so its row opens the resolution dialog.
  resolve: [releaseId: number];
  // Searches the given releases again, for new sources. Peers come and go, so yesterday's answer is not final.
  searchAgain: [releaseIds: number[]];
}>();

type Group = {
  key: string;
  label: string;
  icon: IconName;
  tone: StatusTone;
  // One line for the whole list, shown under the tabs. No per-group header: the tab already names the group.
  hint: string;
  // "resolve" makes a row click open the resolution dialog: the only useful action for a release nobody can pick
  // for, since the ranking is exactly what cannot settle it.
  rowClick: "review" | "resolve";
  matches: (item: ReleaseListItem) => boolean;
};

// One list, one group at a time. Ready is the page you land on.
const GROUPS: Group[] = [
  {
    key: "candidates_found",
    label: "Ready",
    icon: "list",
    tone: "candidates",
    hint: "Download the best source for each, or open a row to choose.",
    rowClick: "review",
    matches: (item) =>
      item.status === "candidates_found" && !item.allCandidatesBelowFloor && !item.hasContestedCandidates,
  },
  {
    key: "search_queued",
    label: "Queued",
    icon: "clock",
    tone: "waiting",
    hint: "Waiting their turn.",
    rowClick: "review",
    matches: (item) => item.status === "search_queued",
  },
  {
    key: "searching",
    label: "Searching",
    icon: "search",
    tone: "active",
    hint: "Searching Soulseek now.",
    rowClick: "review",
    matches: (item) => item.status === "searching",
  },
];

// The group a row belongs to. Hunt loads huntQueue rows only, so counts match the Search queue badge.
const groupIndexByRelease = computed(() => {
  const byRelease = new Map<number, number>();
  for (const item of props.items) {
    const index = GROUPS.findIndex((group) => group.matches(item));
    if (index !== -1) byRelease.set(item.releaseId, index);
  }
  return byRelease;
});

const countsByGroup = computed(() => {
  if (props.groupCounts !== undefined) {
    return [props.groupCounts.ready, props.groupCounts.queued, props.groupCounts.searching];
  }
  const counts = GROUPS.map(() => 0);
  for (const index of groupIndexByRelease.value.values()) counts[index] = (counts[index] ?? 0) + 1;
  return counts;
});

// Group tabs only help when more than one bucket has rows. Otherwise the Search queue badge already says the total.
const showGroupTabs = computed(() => {
  let withRows = 0;
  for (let index = 0; index < GROUPS.length; index += 1) {
    const count = countsByGroup.value[index] ?? 0;
    if (count > 0) withRows += 1;
  }
  return withRows > 1;
});

const DEFAULT_KEY = "candidates_found";
const activeKey = ref(DEFAULT_KEY);
const activeGroup = computed(() => GROUPS.find((group) => group.key === activeKey.value) ?? GROUPS[0]!);
// A group that emptied out after a refresh falls back to Ready.
watch(countsByGroup, (counts) => {
  const index = GROUPS.findIndex((group) => group.key === activeKey.value);
  if (index !== -1 && counts[index] === 0 && activeKey.value !== DEFAULT_KEY) activeKey.value = DEFAULT_KEY;
});

const visibleItems = computed(() => {
  const selectedIndex = GROUPS.findIndex((group) => group.key === activeKey.value);
  return props.items.filter((item) => groupIndexByRelease.value.get(item.releaseId) === selectedIndex);
});

const waitingList = useTemplateRef<HTMLUListElement>("waitingList");
const { slice: visibleSlice, listStyle, rowStyle } = useVirtualWindowList(visibleItems, waitingList, {
  itemHeight: listRowHeight,
});

// Per-row behaviour follows the row's own group.
const rowClickOf = (item: ReleaseListItem): "review" | "resolve" =>
  GROUPS[groupIndexByRelease.value.get(item.releaseId) ?? 0]?.rowClick ?? "review";

const eligibilitySurface = inject(actionEligibilityKey, null);

const downloadableItems = computed(() =>
  props.items.filter(
    (item) =>
      item.status === "candidates_found" && !item.allCandidatesBelowFloor && !item.hasContestedCandidates,
  ),
);

const downloadBestPartition = computed(() =>
  partitionWithSurface(downloadableItems.value, "download_best", eligibilitySurface),
);

const downloadBestLabel = computed(() =>
  laneActionLabel("Download the best source for each", downloadBestPartition.value),
);

// Download best sends every uncontested source at once, whatever the tab shows. It is offered while any exist.
const hasDownloadable = computed(() => downloadableItems.value.length > 0);

const hasSelectable = computed(() =>
  visibleItems.value.some((item) => item.status === "search_queued" || item.status === "searching"),
);

const selected = ref<Set<number>>(new Set());
const selectedCount = computed(() => selected.value.size);

const isSelectable = (item: ReleaseListItem): boolean =>
  item.status === "search_queued" || item.status === "searching";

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

const selectableVisible = computed(() => visibleItems.value.filter(isSelectable));
const allVisibleSelected = computed(
  () =>
    selectableVisible.value.length > 0 &&
    selectableVisible.value.every((item) => selected.value.has(item.releaseId)),
);

// A toggle: clicking a second time takes the visible rows back out instead of adding them again.
const selectAll = (items: ReleaseListItem[]): void => {
  const ids = items.map((item) => item.releaseId);
  selected.value = items.every((item) => selected.value.has(item.releaseId))
    ? new Set([...selected.value].filter((releaseId) => !ids.includes(releaseId)))
    : new Set([...selected.value, ...ids]);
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

    <div v-if="showGroupTabs || items.length > 0" class="filter-toolbar hunt-filters">
      <span v-if="showGroupTabs" id="waiting-filter" class="filter-label">Group</span>
      <nav v-if="showGroupTabs" class="status-seg" aria-labelledby="waiting-filter">
        <template v-for="(group, index) in GROUPS" :key="group.key">
          <button
            v-if="group.key === DEFAULT_KEY || (countsByGroup[index] ?? 0) > 0"
            type="button"
            :aria-pressed="activeKey === group.key"
            @click="activeKey = group.key"
          >
            <span class="tab-icon" :class="`tone-${group.tone}`" aria-hidden="true">
              <AppIcon :name="group.icon" />
            </span>
            {{ group.label }} <span class="count">{{ (countsByGroup[index] ?? 0).toLocaleString() }}</span>
          </button>
        </template>
      </nav>
      <SortSelect :sort="sort" :options="sortOptions" @pick="emit('sort', $event)" />
    </div>

    <ListActionBar
      v-if="visibleItems.length > 0 || hasDownloadable"
      :hint="activeGroup.hint"
      :density="visibleItems.length > 0"
    >
      <button
        v-if="hasDownloadable"
        type="button"
        class="primary compact"
        :disabled="downloadBestPartition.eligible.length === 0"
        :title="downloadBestPartition.blocked.length > 0 ? `${downloadBestPartition.blocked.length} already busy` : undefined"
        @click="emit('downloadBest', downloadBestPartition.eligible)"
      >
        <AppIcon name="download" />
        {{ downloadBestLabel }}
      </button>
      <button v-if="hasSelectable" type="button" class="compact" @click="selectAll(selectableVisible)">
        {{ allVisibleSelected ? "Unselect all" : "Select all" }}
      </button>
    </ListActionBar>

    <ul
      v-if="visibleItems.length > 0"
      ref="waitingList"
      class="releases virtual-list"
      :style="listStyle"
    >
      <ReleaseRow
        v-for="entry in visibleSlice"
        :key="entry.data.releaseId"
        :style="rowStyle(entry.index)"
        :item="entry.data"
        :selectable="isSelectable(entry.data)"
        :selected="selected.has(entry.data.releaseId)"
        :search-busy="false"
        :compact="listCompact"
        :removable="true"
        :review-on-row-click="true"
        :best-candidate-action="true"
        @toggle="toggle(entry.data.releaseId)"
        @review="
          rowClickOf(entry.data) === 'resolve' ? emit('resolve', entry.data.releaseId) : emit('review', entry.data.releaseId)
        "
        @remove="emit('remove', [entry.data.releaseId])"
        @download-best="emit('downloadBestRelease', entry.data.releaseId)"
        @resolve="emit('resolve', entry.data.releaseId)"
      />
    </ul>
    <div v-else-if="props.loaded" class="empty-state" role="status">
      <div class="empty-state-icon" aria-hidden="true">
        <AppIcon name="clock" />
      </div>
      <p class="empty-state-title">Queue is clear</p>
      <p class="empty-state-body muted">Nothing is waiting to be searched or downloaded.</p>
    </div>

    <div v-if="selectedCount > 0" class="selection-bar active" role="region" aria-label="Selected releases">
      <span class="selection-count">{{ selectedCount }} selected</span>
      <button type="button" @click="clearSelection">
        <AppIcon name="x" />
        Clear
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
</style>
