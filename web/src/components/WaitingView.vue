<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from "vue";

import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import type { IconName } from "../icons.ts";
import type { StatusTone } from "../status-labels.ts";
import { useVirtualWindowList } from "../use-virtual-window-list.ts";
import { useListDensity } from "../use-list-density.ts";
import AppIcon from "./AppIcon.vue";
import ListActionBar from "./ListActionBar.vue";
import ReleaseRow from "./ReleaseRow.vue";

const { listCompact, listRowHeight } = useListDensity();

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
  icon: IconName;
  tone: StatusTone;
  // One line for the whole list, shown under the tabs. No per-group header: the tab already names the group.
  hint: string;
  // "resolve" makes a row click open the resolution dialog: the only useful action for a release nobody can pick
  // for, since the ranking is exactly what cannot settle it.
  rowClick: "review" | "resolve";
  matches: (item: ReleaseListItem) => boolean;
};

// One list, one group at a time. Candidates found is the page you land on.
const GROUPS: Group[] = [
  {
    key: "candidates_found",
    label: "Candidates found",
    icon: "list",
    tone: "candidates",
    hint: "Download best takes the top-ranked candidate of each release. Click a row to pick another source, or remove it from search.",
    rowClick: "review",
    matches: (item) =>
      item.status === "candidates_found" && !item.allCandidatesBelowFloor && !item.hasContestedCandidates,
  },
  {
    key: "search_queued",
    label: "Queued",
    icon: "clock",
    tone: "waiting",
    hint: "Waiting for its turn in the search queue. Removing one stops its search before it starts.",
    rowClick: "review",
    matches: (item) => item.status === "search_queued",
  },
  {
    key: "searching",
    label: "Searching",
    icon: "search",
    tone: "active",
    hint: "Asking peers on the network. Removing one stops its search.",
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
// A group that emptied out after a refresh falls back to Candidates found.
watch(countsByGroup, (counts) => {
  const index = GROUPS.findIndex((group) => group.key === activeKey.value);
  if (index !== -1 && counts[index] === 0 && activeKey.value !== DEFAULT_KEY) activeKey.value = DEFAULT_KEY;
});

const visibleItems = computed(() => {
  const selectedIndex = GROUPS.findIndex((group) => group.key === activeKey.value);
  return props.items.filter((item) => groupIndexByRelease.value.get(item.releaseId) === selectedIndex);
});

const waitingList = useTemplateRef<HTMLUListElement>("waitingList");
const { slice: visibleSlice, totalHeight: listHeight, rowOffset } = useVirtualWindowList(visibleItems, waitingList, {
  itemHeight: listRowHeight,
});

const virtualRowStyle = (topPx: number): Record<string, string> => ({
  position: "absolute",
  top: `${topPx}px`,
  left: "0",
  right: "0",
});

// Per-row behaviour follows the row's own group.
const rowClickOf = (item: ReleaseListItem): "review" | "resolve" =>
  GROUPS[groupIndexByRelease.value.get(item.releaseId) ?? 0]?.rowClick ?? "review";

// Download best sends every plain candidate at once, whatever the tab shows. It is offered while any exist.
const hasDownloadable = computed(() => (countsByGroup.value[0] ?? 0) > 0);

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

    <div v-if="showGroupTabs" class="filter-toolbar hunt-filters">
      <span id="waiting-filter" class="filter-label">Group</span>
      <nav class="status-seg" aria-labelledby="waiting-filter">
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
            {{ group.label }} <span class="count">{{ countsByGroup[index] }}</span>
          </button>
        </template>
      </nav>
    </div>

    <ListActionBar
      v-if="visibleItems.length > 0 || hasDownloadable"
      :hint="activeGroup.hint"
      :density="visibleItems.length > 0"
    >
      <button
        v-if="hasDownloadable"
        type="button"
        class="primary"
        :disabled="bulkBusy"
        @click="emit('downloadBest')"
      >
        <AppIcon name="download" />
        Download best candidates
      </button>
      <button v-if="hasSelectable" type="button" class="compact" @click="selectAll(visibleItems.filter(isSelectable))">
        Select all
      </button>
    </ListActionBar>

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
        :compact="listCompact"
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
    <div v-else class="empty-state" role="status">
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
