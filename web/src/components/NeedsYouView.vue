<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from "vue";

import type { InboxCounts, InboxLane } from "../../../src/releases/inbox-lanes.ts";
import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import { failureReasonLabel, type FailureReason } from "../../../src/releases/failure-reason.ts";
import type { IconName } from "../icons.ts";
import type { StatusTone } from "../status-labels.ts";
import { fetchReleases } from "../api.ts";
import { useListDensity } from "../use-list-density.ts";
import { useVirtualWindowList } from "../use-virtual-window-list.ts";
import AppIcon from "./AppIcon.vue";
import ListActionBar from "./ListActionBar.vue";
import ReleaseRow from "./ReleaseRow.vue";

const NEEDS_YOU_LIMIT = 500;

const { listCompact, listRowHeight } = useListDensity();

type LaneConfig = {
  lane: InboxLane;
  label: string;
  icon: IconName;
  tone: StatusTone;
  hint: string;
  rowClick: "review" | "resolve";
  empty: string;
};

const LANES: LaneConfig[] = [
  {
    lane: "library",
    label: "Can't file",
    icon: "alert",
    tone: "failed",
    hint: "The library folder could not be written. Fix the folder in Settings, then retry.",
    rowClick: "review",
    empty: "Nothing is blocked on the library folder.",
  },
  {
    lane: "contested",
    label: "Sources disagree",
    icon: "sliders",
    tone: "attention",
    hint: "Compare sources before you take one. There is no safe bulk action here.",
    rowClick: "resolve",
    empty: "No sources need a side-by-side choice.",
  },
  {
    lane: "below_floor",
    label: "Under your floor",
    icon: "minus-circle",
    tone: "attention",
    hint: "Only sources below your quality floor were offered. Hunt again for better ones, or take one anyway.",
    rowClick: "review",
    empty: "Nothing is waiting below your quality floor.",
  },
  {
    lane: "search_failed",
    label: "Search errored",
    icon: "search",
    tone: "failed",
    hint: "Fix the search terms and hunt again.",
    rowClick: "review",
    empty: "No searches are waiting on new terms.",
  },
  {
    lane: "download_gave_up",
    label: "Download gave up",
    icon: "x-circle",
    tone: "failed",
    hint: "Auto-retry spent its attempts. Retry by hand or hunt for another source.",
    rowClick: "review",
    empty: "No downloads are waiting on you after auto-retry stopped.",
  },
];

const props = defineProps<{
  counts: InboxCounts;
  refreshToken: number;
  busy: boolean;
  bulkBusy: boolean;
  notice: string | null;
  selected: ReadonlySet<number>;
}>();

const emit = defineEmits<{
  search: [releaseId: number, query: string];
  retry: [releaseId: number];
  review: [releaseId: number];
  resolve: [releaseId: number];
  downloadBestRelease: [releaseId: number];
  searchAgain: [releaseIds: number[]];
  toggle: [releaseId: number];
  selectAll: [releaseIds: number[]];
  openSettings: [];
}>();

const items = ref<ReleaseListItem[]>([]);
const loadError = ref<string | null>(null);
const loading = ref(false);
const activeLane = ref<InboxLane>("contested");
const reasonFilter = ref<FailureReason | "all">("all");

const countForLane = (lane: InboxLane): number => {
  switch (lane) {
    case "library":
      return props.counts.library;
    case "contested":
      return props.counts.contested;
    case "below_floor":
      return props.counts.below_floor;
    case "search_failed":
      return props.counts.search_failed;
    case "download_gave_up":
      return props.counts.download_gave_up;
    default:
      return 0;
  }
};

const pickDefaultLane = (): void => {
  for (const config of LANES) {
    if (countForLane(config.lane) > 0) {
      activeLane.value = config.lane;
      return;
    }
  }
  activeLane.value = "contested";
};

watch(
  () => props.counts,
  () => {
  if (!LANES.some((lane) => lane.lane === activeLane.value && countForLane(lane.lane) > 0)) {
      pickDefaultLane();
    }
  },
  { deep: true },
);

const activeConfig = computed(() => LANES.find((lane) => lane.lane === activeLane.value) ?? LANES[0]!);

const reasonGroups = computed(() => {
  if (activeLane.value !== "download_gave_up") return [];
  const tally = new Map<FailureReason, number>();
  for (const item of items.value) {
    const reason = item.failureReason ?? ("other_download" as FailureReason);
    tally.set(reason, (tally.get(reason) ?? 0) + 1);
  }
  return [...tally.entries()].sort((a, b) => b[1] - a[1]);
});

const visibleItems = computed(() => {
  if (activeLane.value !== "download_gave_up" || reasonFilter.value === "all") return items.value;
  return items.value.filter((item) => (item.failureReason ?? "other_download") === reasonFilter.value);
});

const needsList = useTemplateRef<HTMLUListElement>("needsList");
const { slice: visibleSlice, totalHeight: listHeight, rowOffset } = useVirtualWindowList(visibleItems, needsList, {
  itemHeight: listRowHeight,
});

const virtualRowStyle = (topPx: number): Record<string, string> => ({
  position: "absolute",
  top: `${topPx}px`,
  left: "0",
  right: "0",
});

const rowClickOf = (item: ReleaseListItem): "review" | "resolve" =>
  item.hasContestedCandidates && !item.allCandidatesBelowFloor ? "resolve" : activeConfig.value.rowClick;

const load = async (): Promise<void> => {
  loading.value = true;
  try {
    const result = await fetchReleases({
      lane: activeLane.value,
      limit: NEEDS_YOU_LIMIT,
      offset: 0,
      facets: false,
    });
    items.value = result.items;
    loadError.value = null;
    reasonFilter.value = "all";
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    loading.value = false;
  }
};

watch(activeLane, () => void load());
watch(
  () => props.refreshToken,
  () => void load(),
);
onMounted(() => {
  pickDefaultLane();
  void load();
});

const onManualSearch = (releaseId: number, query: string): void => {
  emit("search", releaseId, query);
};

const selectableOnLane = (lane: InboxLane): boolean =>
  lane === "download_gave_up" || lane === "search_failed" || lane === "below_floor";
</script>

<template>
  <section class="needs-you">
    <div v-if="counts.library > 0" class="callout bad" role="status">
      <span class="callout-icon tone-failed" aria-hidden="true"><AppIcon name="alert" /></span>
      <div class="callout-body">
        <h2>{{ counts.library }} {{ counts.library === 1 ? "release" : "releases" }} cannot be filed</h2>
        <p class="muted">
          The library folder could not be written. Later downloads may hit the same wall until the folder is fixed.
        </p>
        <div class="callout-actions">
          <button type="button" class="primary compact" @click="emit('openSettings')">Open Settings</button>
          <button type="button" class="compact" @click="activeLane = 'library'">Show them</button>
        </div>
      </div>
    </div>

    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <div class="filter-panel hunt-filters">
      <div class="filter-row">
        <span id="needs-you-filter" class="filter-label">Queue</span>
        <nav class="tabs" aria-labelledby="needs-you-filter">
          <template v-for="config in LANES" :key="config.lane">
            <button
              v-if="countForLane(config.lane) > 0"
              type="button"
              :class="{ active: activeLane === config.lane }"
              :aria-pressed="activeLane === config.lane"
              @click="activeLane = config.lane"
            >
              <span class="tab-icon" :class="`tone-${config.tone}`" aria-hidden="true">
                <AppIcon :name="config.icon" />
              </span>
              {{ config.label }} <span class="count">{{ countForLane(config.lane) }}</span>
            </button>
          </template>
        </nav>
      </div>
    </div>

    <div
      v-if="activeLane === 'download_gave_up' && reasonGroups.length > 1"
      class="filter-panel"
    >
      <div class="filter-row">
        <span class="filter-label">Cause</span>
        <nav class="tabs">
          <button
            type="button"
            :class="{ active: reasonFilter === 'all' }"
            :aria-pressed="reasonFilter === 'all'"
            @click="reasonFilter = 'all'"
          >
            All <span class="count">{{ items.length }}</span>
          </button>
          <button
            v-for="[reason, count] in reasonGroups"
            :key="reason"
            type="button"
            :class="{ active: reasonFilter === reason }"
            :aria-pressed="reasonFilter === reason"
            @click="reasonFilter = reason"
          >
            {{ failureReasonLabel(reason) }} <span class="count">{{ count }}</span>
          </button>
        </nav>
      </div>
    </div>

    <ListActionBar v-if="visibleItems.length > 0" :hint="activeConfig.hint" :density="true">
      <button
        v-if="activeLane === 'below_floor'"
        type="button"
        class="primary"
        :disabled="bulkBusy"
        @click="emit('searchAgain', visibleItems.map((item) => item.releaseId))"
      >
        <AppIcon name="refresh" />
        Hunt again ({{ visibleItems.length }})
      </button>
      <button
        v-if="selectableOnLane(activeLane)"
        type="button"
        class="compact"
        @click="emit('selectAll', visibleItems.map((item) => item.releaseId))"
      >
        Select all
      </button>
    </ListActionBar>

    <ul
      v-if="visibleItems.length > 0"
      ref="needsList"
      class="releases virtual-list"
      :style="{ height: `${listHeight}px` }"
    >
      <ReleaseRow
        v-for="entry in visibleSlice"
        :key="entry.data.releaseId"
        :style="virtualRowStyle(rowOffset(entry.index))"
        :item="entry.data"
        :selectable="selectableOnLane(activeLane)"
        :selected="selected.has(entry.data.releaseId)"
        :search-busy="busy"
        :download-busy="bulkBusy"
        :compact="listCompact"
        :review-on-row-click="true"
        :best-candidate-action="activeLane === 'below_floor' || activeLane === 'contested'"
        @toggle="emit('toggle', entry.data.releaseId)"
        @manualSearch="(query) => onManualSearch(entry.data.releaseId, query)"
        @retry="emit('retry', entry.data.releaseId)"
        @review="
          rowClickOf(entry.data) === 'resolve'
            ? emit('resolve', entry.data.releaseId)
            : emit('review', entry.data.releaseId)
        "
        @resolve="emit('resolve', entry.data.releaseId)"
        @download-best="emit('downloadBestRelease', entry.data.releaseId)"
      />
    </ul>
    <p v-else-if="!loading" class="muted empty">{{ activeConfig.empty }}</p>
  </section>
</template>

<style scoped>
.callout {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 12px;
  padding: 12px 14px;
  margin: 0 0 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--panel);
}
.callout.bad {
  border-color: color-mix(in srgb, var(--bad) 35%, var(--border));
  background: color-mix(in srgb, var(--bad) 8%, var(--panel));
}
.callout-icon {
  display: flex;
  align-items: flex-start;
  padding-top: 2px;
}
.callout-body h2 {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 600;
}
.callout-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.empty {
  margin: 10px 0 0;
  font-size: 13px;
}
</style>
