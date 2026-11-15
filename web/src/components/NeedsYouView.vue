<script setup lang="ts">
import { computed, inject, onMounted, ref, useTemplateRef, watch } from "vue";

import type { InboxCounts, InboxLane, RetryableInboxLane } from "../../../src/releases/inbox-lanes.ts";
import type { ReleaseListItem, SortKey } from "../../../src/releases/list-releases.ts";
import type { SortOption } from "../list-sort.ts";
import SortSelect from "./SortSelect.vue";
import {
  failureReasonLabel,
  libraryMoveUserHint,
  searchStoppedUserHint,
  type FailureReason,
} from "../../../src/releases/failure-reason.ts";
import {
  fetchMonitor,
  fetchReleases,
  optInIncompleteAlbum,
  recoverStuckSearches,
} from "../api.ts";
import { duplicateShellNotice, errorMessageFor } from "../format.ts";
import { NEEDS_YOU_LANES } from "../needs-you-lanes.ts";
import { useListDensity } from "../use-list-density.ts";
import { useVirtualWindowList } from "../use-virtual-window-list.ts";
import AppIcon from "./AppIcon.vue";
import ListActionBar from "./ListActionBar.vue";
import ReleaseRow from "./ReleaseRow.vue";
import {
  actionEligibilityKey,
  emptyPartition,
  laneActionLabel,
  partitionWithSurface,
} from "../composables/action-eligibility-context.ts";

import type { PageSize } from "../../../src/settings/page-size.ts";

const { listCompact, listRowHeight } = useListDensity();

const props = defineProps<{
  lane: InboxLane;
  counts: InboxCounts;
  refreshToken: number;
  page: number;
  pageSize: PageSize;
  busy: boolean;
  notice: string | null;
  selected: ReadonlySet<number>;
  sort: SortKey;
  sortOptions: SortOption[];
}>();

const emit = defineEmits<{
  sort: [sort: SortKey];
  search: [releaseId: number, query: string];
  retry: [releaseId: number];
  review: [releaseId: number];
  resolve: [releaseId: number];
  downloadBestRelease: [releaseId: number];
  searchAgain: [releaseIds: number[]];
  retryAll: [releaseIds: number[]];
  retryInboxLane: [lane: RetryableInboxLane];
  toggle: [releaseId: number];
  selectAll: [releaseIds: number[]];
  openSettings: [];
  // Rows plus lane total so App can paginate and weigh selections against releases the Collection never fetched.
  loaded: [items: ReleaseListItem[], total: number];
  // The lane read finished (or failed). App drops the skeleton a lane switch raised on this, not on `loaded`,
  // which also fires for shell-triggered reloads over a list that is already on screen.
  settled: [];
  inboxRefresh: [];
  // Hunt/retry-all buttons resolve the whole lane on the server — not only the visible page.
  huntLane: [lane: InboxLane];
}>();

const items = ref<ReleaseListItem[]>([]);
const loadError = ref<string | null>(null);
const loading = ref(false);
const optInBusy = ref<number | null>(null);
const laneTotal = ref(0);
const reasonFilter = ref<FailureReason | "all">("all");

const showIncompleteAlbumActionBar = computed(
  () =>
    props.lane === "incomplete_album" &&
    (props.counts.incomplete_album > 0 ||
      props.counts.incomplete_album_addable > 0 ||
      visibleItems.value.length > 0),
);

/** One release in Incomplete tracklist → open the track spine (gaps) instead of a list with a single row. */
let autoReviewedForLane = false;

const maybeAutoOpenSoleIncomplete = (): void => {
  if (props.lane !== "incomplete_album" || loading.value || autoReviewedForLane) return;
  if (visibleItems.value.length !== 1) return;
  autoReviewedForLane = true;
  emit("review", visibleItems.value[0]!.releaseId);
};

const laneConfig = computed(
  () => NEEDS_YOU_LANES.find((entry) => entry.lane === props.lane) ?? NEEDS_YOU_LANES[0]!,
);

const reasonGroups = computed(() => {
  if (props.lane !== "download_gave_up") return [];
  const tally = new Map<FailureReason, number>();
  for (const item of items.value) {
    const reason = item.failureReason ?? ("other_download" as FailureReason);
    tally.set(reason, (tally.get(reason) ?? 0) + 1);
  }
  return [...tally.entries()].sort((a, b) => b[1] - a[1]);
});

const visibleItems = computed(() => {
  if (props.lane !== "download_gave_up" || reasonFilter.value === "all") return items.value;
  return items.value.filter((item) => (item.failureReason ?? "other_download") === reasonFilter.value);
});

const needsList = useTemplateRef<HTMLUListElement>("needsList");
const { slice: visibleSlice, listStyle, rowStyle } = useVirtualWindowList(visibleItems, needsList, {
  itemHeight: listRowHeight,
});

const rowClickOf = (item: ReleaseListItem): "review" | "resolve" => {
  if (props.lane === "incomplete_album") return "review";
  return item.hasContestedCandidates && !item.allCandidatesBelowFloor ? "resolve" : laneConfig.value.rowClick;
};

const addToIncompleteLane = async (releaseId: number): Promise<void> => {
  optInBusy.value = releaseId;
  try {
    await optInIncompleteAlbum(releaseId);
    autoReviewedForLane = true;
    emit("inboxRefresh");
    emit("review", releaseId);
  } catch (error) {
    loadError.value = errorMessageFor(error);
  } finally {
    optInBusy.value = null;
  }
};

/** Opt-in shorts on first open so the track spine can queue gaps without a separate backlog step. */
const openIncompleteAlbum = (item: ReleaseListItem): void => {
  if (item.incompleteBacklog === false) {
    void addToIncompleteLane(item.releaseId);
    return;
  }
  emit("review", item.releaseId);
};

// Live events can ask for a reload while one is already running. Coalesce those into a single
// follow-up load instead of overlapping fetches that flap `loading` and hide the list.
let loadAgain = false;
const load = async (): Promise<void> => {
  if (loading.value) {
    loadAgain = true;
    return;
  }
  loading.value = true;
  try {
    const result = await fetchReleases({
      lane: props.lane,
      limit: props.pageSize,
      offset: (props.page - 1) * props.pageSize,
      facets: false,
      sort: props.sort,
    });
    items.value = result.items;
    laneTotal.value = result.total;
    loadError.value = null;
    reasonFilter.value = "all";
    emit("loaded", items.value, result.total);
    maybeAutoOpenSoleIncomplete();
  } catch (error) {
    loadError.value = errorMessageFor(error);
  } finally {
    loading.value = false;
    // Reported even on failure: a failed read is an answer, and the shell should not keep a skeleton up over it.
    // A follow-up load is queued below, and its own end is the one the shell needs.
    if (!loadAgain) emit("settled");
    if (loadAgain) {
      loadAgain = false;
      void load();
    }
  }
};

watch(() => props.lane, (lane) => {
  autoReviewedForLane = false;
  // The previous lane's rows are not this lane's. Dropping them in the same tick as the lane change repaints once:
  // no frame where the new title sits above the old rows. The empty list is the visual placeholder here.
  items.value = [];
  laneTotal.value = 0;
  // One read per switch: the lane watcher is the only thing that loads on a lane change. The shell used to bump
  // refreshToken as well, which sent the same request a second time and held the switch open until the slower copy
  // answered.
  void load();
});
watch(() => props.sort, () => void load());
watch(() => [props.page, props.pageSize] as const, () => void load());
watch(
  () => props.refreshToken,
  () => {
    void load();
    void refreshStuckFlag();
  },
);
watch(
  () => props.counts,
  () => void loadLibraryIncidentMessages(),
  { deep: true },
);
onMounted(() => {
  void load();
  void loadLibraryIncidentMessages();
  void refreshStuckFlag();
});

const onManualSearch = (releaseId: number, query: string): void => {
  emit("search", releaseId, query);
};

// Selecting rows only pays off where a bulk action beats the row's own button. The other lanes have no bulk
// action at all (App.vue's bulkSelectionAction), so a Select all there would select rows nothing can act on.
const selectableOnLane = (lane: InboxLane): boolean =>
  lane === "library" || lane === "download_gave_up" || lane === "search_failed" || lane === "searched_no_match";

const allVisibleSelected = computed(
  () => visibleItems.value.length > 0 && visibleItems.value.every((item) => props.selected.has(item.releaseId)),
);

const libraryMessages = ref<(string | null)[]>([]);
const stuckSearches = ref(false);
const recoverBusy = ref(false);
const recoverNotice = ref<string | null>(null);

const libraryIncident = computed(() => {
  if (props.counts.library === 0) return null;
  const messages =
    props.lane === "library" ? items.value.map((item) => item.statusMessage) : libraryMessages.value;
  return libraryMoveUserHint(props.counts.library, messages);
});

const searchIncident = computed(() => {
  if (props.lane !== "search_failed" || props.counts.search_failed === 0) return null;
  return searchStoppedUserHint(
    props.counts.search_failed,
    items.value.map((item) => item.statusMessage),
  );
});

const refreshStuckFlag = async (): Promise<void> => {
  if (props.lane !== "search_failed") return;
  try {
    const monitor = await fetchMonitor();
    stuckSearches.value = monitor.stuckSearches;
  } catch {
    stuckSearches.value = false;
  }
};

const clearStuckSearches = async (): Promise<void> => {
  recoverBusy.value = true;
  recoverNotice.value = null;
  try {
    const result = await recoverStuckSearches();
    const parts: string[] = [];
    if (result.resetSearching > 0) parts.push(`${result.resetSearching} reset`);
    if (result.markedFailed > 0) parts.push(`${result.markedFailed} marked failed`);
    recoverNotice.value =
      parts.length > 0 ? `Cleared stuck searches (${parts.join(", ")}).` : "Nothing was stuck.";
    await refreshStuckFlag();
    await load();
  } catch (error) {
    recoverNotice.value = errorMessageFor(error);
  } finally {
    recoverBusy.value = false;
  }
};

const eligibilitySurface = inject(actionEligibilityKey, null);

const libraryRetryPartition = computed(() =>
  props.lane === "library" ? partitionWithSurface(items.value, "retry", eligibilitySurface) : emptyPartition(),
);

const huntAgainPartition = computed(() =>
  partitionWithSurface(visibleItems.value, "hunt", eligibilitySurface),
);

const libraryRetryLabel = computed(() =>
  laneActionLabel("Try filing again", libraryRetryPartition.value),
);
const huntAgainLabel = computed(() => laneActionLabel("Hunt again", huntAgainPartition.value));

const visibleNotice = computed(() => {
  const notice = props.notice;
  if (notice === null || duplicateShellNotice(notice, loadError.value)) return null;
  return notice;
});

const loadLibraryIncidentMessages = async (): Promise<void> => {
  if (props.counts.library === 0) return;
  try {
    const result = await fetchReleases({ lane: "library", limit: 50, offset: 0, facets: false });
    libraryMessages.value = result.items.map((item) => item.statusMessage);
  } catch {
    libraryMessages.value = [];
  }
};
</script>

<template>
  <section class="needs-you">
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
    <p v-if="visibleNotice" class="notice" role="status">{{ visibleNotice }}</p>
    <p v-if="recoverNotice" class="notice" role="status">{{ recoverNotice }}</p>

    <div v-if="searchIncident && lane === 'search_failed'" class="library-incident-banner" role="status">
      <span class="filter-label">Search</span>
      <div class="library-incident-main">
        <p class="library-incident-lead">
          <span class="tab-icon tone-failed" aria-hidden="true"><AppIcon name="search" /></span>
          {{ searchIncident.lead }}
        </p>
        <p class="muted library-incident-detail">{{ searchIncident.detail }}</p>
      </div>
      <div class="library-incident-actions">
        <button
          v-if="counts.search_failed > 0"
          type="button"
          class="primary compact"
          @click="emit('retryInboxLane', 'search_failed')"
        >
          <AppIcon name="refresh" />
          Retry all ({{ counts.search_failed }})
        </button>
        <button
          v-if="stuckSearches"
          type="button"
          class="compact"
          :disabled="recoverBusy"
          @click="clearStuckSearches"
        >
          Clear stuck searches
        </button>
      </div>
    </div>

    <div v-if="libraryIncident && lane === 'library'" class="library-incident-banner" role="status">
      <span class="filter-label">Filing</span>
      <div class="library-incident-main">
        <p class="library-incident-lead">
          <span class="tab-icon tone-failed" aria-hidden="true"><AppIcon name="alert" /></span>
          {{ libraryIncident.lead }}
        </p>
        <p class="muted library-incident-detail">{{ libraryIncident.detail }}</p>
      </div>
      <div class="library-incident-actions">
        <button
          v-if="counts.library > 0"
          type="button"
          class="primary compact"
          :disabled="libraryRetryPartition.eligible.length === 0"
          :title="libraryRetryPartition.blocked.length > 0 ? `${libraryRetryPartition.blocked.length} already busy` : undefined"
          @click="emit('retryInboxLane', 'library')"
        >
          <AppIcon name="refresh" />
          {{ libraryRetryLabel }}
        </button>
        <button type="button" class="compact" @click="emit('openSettings')">Library folder…</button>
      </div>
    </div>

    <div class="filter-toolbar hunt-filters">
      <SortSelect :sort="sort" :options="sortOptions" @pick="emit('sort', $event)" />
    </div>

    <ListActionBar
      v-if="
        showIncompleteAlbumActionBar ||
        visibleItems.length > 0 ||
        (lane === 'download_gave_up' && reasonGroups.length > 1)
      "
      :hint="
        lane === 'library'
          ? (libraryIncident?.detail ?? laneConfig.hint)
          : lane === 'search_failed'
            ? (searchIncident?.detail ?? laneConfig.hint)
            : laneConfig.hint
      "
      :density="true"
    >
      <label v-if="lane === 'download_gave_up' && reasonGroups.length > 1" class="cause-filter">
        <span class="visually-hidden">Filter by what went wrong</span>
        <select v-model="reasonFilter">
          <option value="all">Everything ({{ items.length }})</option>
          <option v-for="[reason, count] in reasonGroups" :key="reason" :value="reason">
            {{ failureReasonLabel(reason) }} ({{ count }})
          </option>
        </select>
      </label>
      <button
        v-if="lane === 'below_floor' && visibleItems.length > 0"
        type="button"
        class="primary compact"
        :disabled="huntAgainPartition.eligible.length === 0"
        :title="huntAgainPartition.blocked.length > 0 ? `${huntAgainPartition.blocked.length} already busy` : undefined"
        @click="emit('searchAgain', huntAgainPartition.eligible)"
      >
        <AppIcon name="refresh" />
        {{ huntAgainLabel }}
      </button>
      <!-- These three ask the server for the whole lane, not only the page on screen. -->
      <button
        v-else-if="lane === 'searched_no_match' && counts.searched_no_match > 0"
        type="button"
        class="primary compact"
        :disabled="busy"
        @click="emit('huntLane', lane)"
      >
        <AppIcon name="refresh" />
        Hunt again ({{ counts.searched_no_match }})
      </button>
      <button
        v-else-if="lane === 'download_gave_up' && counts.download_gave_up > 0"
        type="button"
        class="primary compact"
        @click="emit('retryInboxLane', lane)"
      >
        <AppIcon name="refresh" />
        Retry all ({{ counts.download_gave_up }})
      </button>
      <button
        v-if="selectableOnLane(lane) && visibleItems.length > 0"
        type="button"
        class="compact"
        @click="emit('selectAll', visibleItems.map((item) => item.releaseId))"
      >
        {{ allVisibleSelected ? "Unselect all" : "Select all" }}
      </button>
    </ListActionBar>

    <ul
      v-if="lane !== 'incomplete_album' && visibleItems.length > 0"
      ref="needsList"
      class="releases virtual-list"
      :style="listStyle"
    >
      <ReleaseRow
        v-for="entry in visibleSlice"
        :key="entry.data.releaseId"
        :style="rowStyle(entry.index)"
        :item="entry.data"
        :selectable="selectableOnLane(lane)"
        :selected="selected.has(entry.data.releaseId)"
        :search-busy="busy"
        :compact="listCompact"
        :review-on-row-click="true"
        :best-candidate-action="lane === 'below_floor' || lane === 'contested'"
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
    <template v-else-if="lane === 'incomplete_album'">
      <ul
        v-if="visibleItems.length > 0"
        ref="needsList"
        class="releases virtual-list"
        :style="listStyle"
      >
        <ReleaseRow
          v-for="entry in visibleSlice"
          :key="entry.data.releaseId"
          :style="rowStyle(entry.index)"
          :item="entry.data"
          :selectable="false"
          :selected="false"
          :search-busy="busy"
          :compact="listCompact"
          :review-on-row-click="true"
          @review="
            rowClickOf(entry.data) === 'resolve'
              ? emit('resolve', entry.data.releaseId)
              : openIncompleteAlbum(entry.data)
          "
          @resolve="emit('resolve', entry.data.releaseId)"
        />
      </ul>
      <div v-else-if="!loading" class="empty-state" role="status">
        <div class="empty-state-icon" aria-hidden="true">
          <AppIcon :name="laneConfig.icon" />
        </div>
        <p class="empty-state-title">{{ laneConfig.emptyTitle }}</p>
        <p class="empty-state-body muted">{{ laneConfig.empty }}</p>
      </div>
    </template>
    <template v-else-if="visibleItems.length === 0 && !loading">
      <div class="empty-state" role="status">
        <div class="empty-state-icon" aria-hidden="true">
          <AppIcon :name="laneConfig.icon" />
        </div>
        <p class="empty-state-title">{{ laneConfig.emptyTitle }}</p>
        <p class="empty-state-body muted">{{ laneConfig.empty }}</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.cause-filter select {
  max-width: min(280px, 100%);
  min-height: var(--control-h);
  padding: 0 var(--control-pad-x);
  font-size: var(--control-font);
}
</style>
