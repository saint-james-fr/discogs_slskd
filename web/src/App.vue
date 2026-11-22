<script setup lang="ts">
import { computed, nextTick, onMounted, provide, ref, useTemplateRef, watch } from "vue";
import { useDebounceFn, useDocumentVisibility, useEventListener, useIntervalFn } from "@vueuse/core";

import type { ReleaseStatus } from "../../src/db/schema.ts";
import type { AutoHuntPhase } from "../../src/auto-hunt/orchestrator.ts";
import type { SettingsResponse } from "../../src/app.ts";
import type { SkippedRelease } from "../../src/batches/batch-runner.ts";
import type { InboxLane, RetryableInboxLane } from "../../src/releases/inbox-lanes.ts";
import type {
  DecadeFilter,
  ListReleasesResult,
  ReleaseListItem,
  SelectionFilter,
  SortKey,
} from "../../src/releases/list-releases.ts";
import { DEFAULT_PAGE_SIZE, isPageSize, type PageSize } from "../../src/settings/page-size.ts";
import { duplicateShellNotice, errorMessageFor, TRANSIENT_NOTICE } from "./format.ts";
import {
  actionEligibilityKey,
  partitionSelectedReleases,
  pendingFromWorkQueue,
  type ActionEligibilitySurface,
} from "./composables/action-eligibility-context.ts";
import type { ReleaseActionKind } from "../../src/releases/action-eligibility.ts";
import {
  cancelDownloads,
  fetchActiveDownloads,
  fetchActivityEntry,
  fetchAutoHunt,
  fetchDiskSpace,
  fetchConfig,
  fetchHealth,
  fetchOnboarding,
  fetchFacetSummary,
  fetchInboxCounts,
  fetchReleases,
  fetchReleasesIfChanged,
  cancelBulkJob,
  fetchWorkQueue,
  type EnqueueBulkResult,
  type WorkQueueSnapshot,
  openLibraryFolder,
  openReleaseFolder,
  queueBestCandidates,
  removeFromSearch,
  retryInboxLane,
  retryReleases,
  startBatch,
  startBatchByFilter,
  startReleaseSearch,
  uploadCollectionCsv,
  type BatchFilter,
  type InboxCounts,
  type ReleasesQuery,
  type SearchQueueSummary,
  type StartBatchResponse,
} from "./api.ts";
import {
  STATUS_ICONS,
  STATUS_LABELS,
  STATUS_ORDER,
  STATUS_TONES,
  type StatusTone,
} from "./status-labels.ts";
import {
  VIEW_TITLES,
  parseRoute,
  parseNeedsYouLane,
  pathOf,
  pathOfNeedsYouLane,
  isSetupPath,
  setupPath,
  huntStageForPath,
  HUNT_STAGE_LABELS,
  parseHuntStage,
  parseReleaseCompareId,
  parseReleaseMissingId,
  parseReleaseId,
  pathOfHuntStage,
  preferredCanonicalPath,
  releaseComparePath,
  releaseMissingPath,
  releasePath,
  type AppView,
  type HuntStage,
} from "./route.ts";
import {
  NEEDS_YOU_LANES,
  countForNeedsYouLane,
  railCountForNeedsYouLane,
  defaultNeedsYouLane,
  needsYouLaneLabel,
} from "./needs-you-lanes.ts";
import { helpNavHref, type HelpNavTarget } from "./help-nav.ts";
import { statisticsNavHref, type StatisticsNavTarget } from "./statistics-nav.ts";
import { EMPTY_QUERY, parseListQuery, toSearch, type CoverageFilter, type ListQuery } from "./query.ts";
import type { IconName } from "./icons.ts";
import { liveKey, useLive } from "./live/use-live.ts";
import ReleasePanel from "./components/ReleasePanel.vue";
import MissingTracksWorkspace from "./components/MissingTracksWorkspace.vue";
import ResolutionModal from "./components/ResolutionModal.vue";
import NeedsYouView from "./components/NeedsYouView.vue";
import HandlingView from "./components/HandlingView.vue";
import LiveStatus from "./components/LiveStatus.vue";
import PageSummaryStrip, { type PageSummaryItem } from "./components/PageSummaryStrip.vue";
import ManualSearchView from "./components/ManualSearchView.vue";
import MonitorView from "./components/MonitorView.vue";
import AppBrand from "./components/AppBrand.vue";
import AppIcon from "./components/AppIcon.vue";
import ReleaseRow from "./components/ReleaseRow.vue";
import type { ActiveDownload } from "../../src/downloads/active-downloads.ts";
import SettingsPanel from "./components/SettingsPanel.vue";
import HelpView from "./components/HelpView.vue";
import StatisticsView from "./components/StatisticsView.vue";
import SetupWizard from "./components/SetupWizard.vue";
import WaitingView from "./components/WaitingView.vue";
import AutoHuntView from "./components/AutoHuntView.vue";
import BottomDock from "./components/BottomDock.vue";
import CommandPalette from "./components/CommandPalette.vue";
import type { CommandItem } from "./components/CommandPalette.vue";
import ToastHost from "./components/ToastHost.vue";
import { createToastApi, provideToast } from "./composables/use-toast.ts";
import { useGapScoutStatusProvider } from "./composables/gap-scout-status.ts";
import { beginPageLoad, endPageLoad, pageSwitching } from "./composables/use-page-loading.ts";
import PageSkeleton from "./components/PageSkeleton.vue";
import { useVirtualWindowList } from "./use-virtual-window-list.ts";
import { useListDensity } from "./use-list-density.ts";
import ListActionBar from "./components/ListActionBar.vue";
import RailMenuBranch from "./components/RailMenuBranch.vue";
import SortSelect from "./components/SortSelect.vue";
import {
  defaultSortForHuntQueue,
  defaultSortForNeedsYou,
  defaultSortForTransfers,
  sortOptionsForHuntQueue,
  sortOptionsForLibrary,
  sortOptionsForNeedsYou,
  sortOptionsForTransfers,
} from "./list-sort.ts";

const toast = createToastApi();
provideToast(toast);
const gapScoutStatus = useGapScoutStatusProvider();

const commandPaletteOpen = ref(false);
// Narrow windows only: the rail is a top bar there, and its menu opens as a panel.
const isNavOpen = ref(false);
const librarySearchRef = ref<HTMLInputElement | null>(null);
const libraryCsvDragDepth = ref(0);
const isLibraryCsvDrag = computed(() => libraryCsvDragDepth.value > 0);

const { listCompact, listRowHeight: collectionRowHeight } = useListDensity();

// Decades present in the collection, oldest first. "unknown" covers releases without a year.
const DECADE_OPTIONS: DecadeFilter[] = [1960, 1970, 1980, 1990, 2000, 2010, 2020, "unknown"];
// First-letter filter. "#" is artists that do not start with a letter, so it comes first.
const LETTER_OPTIONS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const TRANSFER_STATUSES: ReleaseStatus[] = ["queued", "downloading"];
const TRANSFER_FILTER_STATUSES = new Set<ReleaseStatus | "all">([...TRANSFER_STATUSES, "failed", "all"]);
// The Collection lists every release. No good match stays here rather than on the Failed page: the search ran fine,
// nothing broke, and the genre and style filters are how you find better terms for it.
const COLLECTION_STATUSES: ReleaseStatus[] = [...STATUS_ORDER];
const WAITING_PAGE_SIZE = 500;

const scrollListToTop = (): void => {
  document.querySelector<HTMLElement>(".main")?.scrollTo({ top: 0 });
};

// The setup wizard owns its own path and is shown instead of a view, not as one of them.
const isSetup = ref(isSetupPath(window.location.pathname));

// An unknown path is not a page. Clear it before anything reads the address bar again.
const routeAtLoad = isSetup.value ? "library" : parseRoute(window.location.pathname);
const initialView = routeAtLoad === "diagnostics" ? "settings" : routeAtLoad;
if (
  !isSetup.value &&
  initialView === null &&
  parseReleaseId(window.location.pathname) === null &&
  parseReleaseCompareId(window.location.pathname) === null
) {
  window.history.replaceState(null, "", pathOf("library"));
}

// Filters live in the URL, so a filtered view is a link and reload keeps it. An unparseable value is dropped on
// read and the cleaned address is written back once (see query.ts).
const initialQuery = parseListQuery(window.location.search);
if (initialQuery.cleaned && !isSetup.value) {
  const clean = `${pathOf(initialView ?? "library")}${toSearch(initialQuery.query)}`;
  window.history.replaceState(null, "", clean);
}

const normalizePath = (pathname: string): string =>
  pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

const view = ref<AppView>(initialView ?? "library");
const huntStage = ref<HuntStage>(
  parseHuntStage(window.location.pathname) ?? huntStageForPath(window.location.pathname),
);
const diagnosticsFromPath = (pathname: string): boolean => {
  const path = normalizePath(pathname);
  return path === pathOf("diagnostics") || path === "/monitor";
};
const showDiagnostics = ref(!isSetup.value && diagnosticsFromPath(window.location.pathname));
const pageSize = ref<PageSize>(DEFAULT_PAGE_SIZE);
const page = ref(initialQuery.query.page);
const statusFilter = ref<ReleaseStatus | "all">(initialQuery.query.status);
const searchText = ref(initialQuery.query.q);
const decadeFilter = ref<DecadeFilter[]>(initialQuery.query.decades);
const genreFilter = ref<string[]>(initialQuery.query.genres);
const styleFilter = ref<string[]>(initialQuery.query.styles);
// "all", or one entry of LETTER_OPTIONS.
const letterFilter = ref(initialQuery.query.letter);
// Narrows the Collection to albums on disk that are short of their tracklist. It sits beside the status tabs
// rather than in the lane list: the user comes back to it from the In library tab, it is not a destination.
const coverageFilter = ref<CoverageFilter | undefined>(initialQuery.query.coverage);
// The Wantlist is its own page (view === "wantlist"), not a switch inside Library. Every read and every count then
// keys off the view, so the two lists cannot disagree about which scope they are showing.
const wantlistFilter = computed(() => view.value === "wantlist");
const sortKey = ref<SortKey>(initialQuery.query.sort);

const items = ref<ReleaseListItem[]>([]);
const total = ref(0);
const waitingItems = ref<ReleaseListItem[]>([]);
const waitingTotal = ref(0);
// False until the first queue response lands, so the queue does not paint "Queue is clear" while the badge says 6.
const waitingLoaded = ref(false);
const waitingGroupCounts = ref<ListReleasesResult["huntQueueCounts"]>();
const counts = ref<ListReleasesResult["counts"] | null>(null);
// The wantlist's own status split. The collection `counts` never describe wants, so the scope keeps its own.
const wantlistCounts = ref<Record<ReleaseStatus, number> | null>(null);
const decadeCounts = ref<Record<string, number>>({});
const genreCounts = ref<Record<string, number>>({});
const styleCounts = ref<Record<string, number>>({});
const collectionTotal = ref(0);
// Records on the Discogs wantlist, owned or not. Shown beside the record total, never added to it.
const wantlistTotal = ref(0);
// How many albums on disk are short of their tracklist. Null until the first list read, and on views that do
// not compute it, so the tab simply does not appear rather than claiming zero.
const shortAlbumCount = ref<number | null>(null);
const needsYouLane = ref<InboxLane>(
  parseNeedsYouLane(window.location.pathname) ?? "contested",
);

type RailBranch = "library" | "hunt" | "needsYou";

const railBranchActive = (branch: RailBranch): boolean => {
  switch (branch) {
    case "library":
      return view.value === "library";
    case "hunt":
      return view.value === "hunt";
    case "needsYou":
      return view.value === "needs-you";
    default: {
      const _never: never = branch;
      return _never;
    }
  }
};

const inboxCounts = ref<InboxCounts>({
  library: 0,
  contested: 0,
  below_floor: 0,
  incomplete_album: 0,
  incomplete_album_addable: 0,
  search_failed: 0,
  download_gave_up: 0,
  searched_no_match: 0,
  handling: 0,
  needsYou: 0,
});

const loading = ref(false);
// Footer prev/next only: live socket refreshes also flip `loading`, which made pagination buttons flicker.
const pageLoading = ref(false);
// True until the first list response lands. Without it the Library paints "No releases yet" for a frame on every
// cold load, because the collection total is still 0 and nothing is in flight yet.
const hasLoadedOnce = ref(false);
const errorMessage = ref<string | null>(null);

const activeDownloads = ref<ActiveDownload[]>([]);
const activeDownloadsError = ref<string | null>(null);
const activeDownloadsLoading = ref(false);
const selected = ref<Set<number>>(new Set());

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));
const selectedCount = computed(() => selected.value.size);

const mainScroll = useTemplateRef<HTMLElement>("mainScroll");
const collectionList = useTemplateRef<HTMLUListElement>("collectionList");
const {
  slice: collectionSlice,
  listStyle: collectionListStyle,
  rowStyle: collectionRowStyle,
} = useVirtualWindowList(items, collectionList, {
  itemHeight: collectionRowHeight,
  scrollRoot: mainScroll,
});

const transferItems = computed(() => {
  if (statusFilter.value === "all") {
    return items.value.filter((row) => TRANSFER_STATUSES.includes(row.status) || row.status === "failed");
  }
  return items.value.filter((row) => row.status === statusFilter.value);
});

// The whole Failed page, retried at once. The Failed tab and Needs you → Out of retries are the same stopped
// releases; making the user click a hundred row buttons to do what the lane does in one click was the bug.
const failedTransferIds = computed(() =>
  statusFilter.value === "failed" ? transferItems.value.map((row) => row.releaseId) : [],
);

const transferList = useTemplateRef<HTMLUListElement>("transferList");
const {
  slice: transferSlice,
  listStyle: transferListStyle,
  rowStyle: transferRowStyle,
} = useVirtualWindowList(transferItems, transferList, {
  itemHeight: collectionRowHeight,
  scrollRoot: mainScroll,
});

// What is searching now and what waits behind it. New searches join the queue, so buttons stay usable.
const queue = ref<SearchQueueSummary>({ running: null, queued: 0, waitingReleases: 0 });
const bulkWork = ref<WorkQueueSnapshot>({
  search: { running: null, queued: 0, waitingReleases: 0 },
  bulk: { active: null, queued: 0, pendingByKind: { retry: [], download_best: [] } },
});
const batchNotice = ref<string | null>(null);
const isQueueBusy = computed(() => queue.value.running !== null || queue.value.queued > 0);
const isBulkWorkBusy = computed(() => bulkWork.value.bulk.active !== null);
// True only while a start request is in flight, so a double click cannot start two requests.
const isStartingBatch = ref(false);

// Rows a Needs-you lane has loaded. The collection list holds one page; a lane holds its own releases, so a
// selection made there has no row in releaseItemsById without this.
const inboxItems = ref<ReleaseListItem[]>([]);
const inboxLaneTotal = ref(0);
const adoptInboxItems = (loaded: ReleaseListItem[], total: number): void => {
  inboxItems.value = loaded;
  inboxLaneTotal.value = total;
};
const inboxLaneTotalPages = computed(() => Math.max(1, Math.ceil(inboxLaneTotal.value / pageSize.value)));
// A lane read landing is what a lane click was waiting for. Any other reload of Needs you arrives after the page was
// already ready, so nothing was waiting on it. Either way this is the overlay's off switch for that read: dropping
// the skeleton is what used to be forgotten here, and the app sat under a blank sheet until the ceiling fired.
const onNeedsYouSettled = (): void => {
  needsYouDataFresh.value = true;
  endPageLoad();
};

const releaseItemsById = computed(() => {
  const map = new Map<number, ReleaseListItem>();
  for (const item of [...items.value, ...waitingItems.value, ...inboxItems.value]) {
    map.set(item.releaseId, item);
  }
  return map;
});

const actionEligibilitySurface = computed((): ActionEligibilitySurface => ({
  pendingByKind: pendingFromWorkQueue(bulkWork.value),
  onHandlingView: isHandlingView.value,
}));
provide(actionEligibilityKey, actionEligibilitySurface);

const selectedBulkPartition = computed(() => {
  if (selectedCount.value === 0) {
    return { eligible: [] as number[], blocked: [] as { releaseId: number; reason: string }[] };
  }
  const action: ReleaseActionKind = bulkSelectionAction.value === "retry" ? "retry" : "hunt";
  return partitionSelectedReleases(
    [...selected.value],
    releaseItemsById.value,
    action,
    actionEligibilitySurface.value,
  );
});

// The release whose sources panel is open.
const reviewMissingTracks = ref(
  !isSetup.value ? parseReleaseMissingId(window.location.pathname) !== null : false,
);
const reviewReleaseId = ref<number | null>(
  !isSetup.value
    ? (parseReleaseMissingId(window.location.pathname) ?? parseReleaseId(window.location.pathname))
    : null,
);
// Set when ReleasePanel loads; used for the tab title on /release/:id deep links.
const releaseTabTitle = ref<string | null>(null);
// The release whose sources disagree on quality and completeness, so the resolution dialog asks instead of sending.
const compareReleaseId = ref<number | null>(
  !isSetup.value ? parseReleaseCompareId(window.location.pathname) : null,
);
const discogsConfigured = ref(false);
const headerNotice = ref<string | null>(null);
const volumePathsNotice = ref<string | null>(null);
const volumePathsLastCheckAt = ref(0);
const VOLUME_PATHS_IDLE_MS = 30_000;

// The volume banner follows the server's `paths` live event (see the live subscription below): the download poll
// runs every few seconds, probes the volumes and emits only when the state flips. Reading it over HTTP here as well
// used to fire on every navigation, and that read is a statfs plus a readdir of each volume on the server's single
// thread — ~250 ms with the folders on /Volumes, holding every other request on the page behind it. The event is
// both fresher (it fires the moment a mount drops) and free.
const loadVolumePaths = async (force = false): Promise<void> => {
  const now = Date.now();
  if (
    !force &&
    volumePathsNotice.value === null &&
    now - volumePathsLastCheckAt.value < VOLUME_PATHS_IDLE_MS
  ) {
    return;
  }
  volumePathsLastCheckAt.value = now;
  // The server answers this from its own short-lived disk cache when it can, and never probes the volumes for it:
  // the probe belongs to the poll, which already reports through the event.
  try {
    const report = await fetchDiskSpace();
    volumePathsNotice.value =
      report.pathsReachable === false ? (report.pathOutageMessage ?? "A library or download folder could not be read.") : null;
  } catch {
    volumePathsNotice.value = null;
  }
};

// A warning or error that is not tied to one release is a statement about the app as a whole: the volume went away,
// the store cannot be written. Those are the ones worth interrupting someone for. Per-release failures are 947 of the
// last 2,000 lines and already have their own destinations (Needs you, Handling), so they stay out of the toaster.
const surfaceActivity = async (activityId: number): Promise<void> => {
  try {
    const entry = await fetchActivityEntry(activityId);
    if (entry === null) return;
    if (entry.releaseId !== null) return;
    if (entry.level !== "warn" && entry.level !== "error") return;
    // The same outage can be logged twice (once by the poller, once by auto-hunt); the banner already carries it.
    if (volumePathsNotice.value !== null && entry.message === volumePathsNotice.value) return;
    toast.push(entry.message, "error", 4500);
  } catch {
    // A toast is a nicety: a failed lookup must not disturb the view.
  }
};

const visibleBatchNotice = computed((): string | null => {
  const notice = batchNotice.value;
  if (notice === null) return null;
  const shell = errorMessage.value ?? activeDownloadsError.value;
  return duplicateShellNotice(notice, shell) ? null : notice;
});

const isHuntView = computed(() => view.value === "hunt");
const isHuntQueue = computed(() => isHuntView.value && huntStage.value === "queue");
const isHuntTransfers = computed(() => isHuntView.value && huntStage.value === "transfers");
const isHuntAuto = computed(() => isHuntView.value && huntStage.value === "auto");
// Both Library pages render the same list, so "is this the release list" covers either one.
const isLibraryView = computed(() => view.value === "library" || view.value === "wantlist");
const isNeedsYouView = computed(() => view.value === "needs-you");
const isHandlingView = computed(() => view.value === "handling");

// Views that load their own data say when the first response for the page now on screen has landed. A lane click
// marks Needs you stale; switching to any of the others always does, and each stamps its own readiness on arrival.
// The readiness is also what stops the overlay being raised again by this watcher, so it must be set before the
// matching endPageLoad: an "end" that arrives while the flag is still false leaves the next render to raise it anew.
const needsYouDataFresh = ref(false);
const statsDataFresh = ref(false);
const handlingDataFresh = ref(false);
const onStatsLoaded = (): void => {
  statsDataFresh.value = true;
  endPageLoad();
};
const onHandlingLoaded = (): void => {
  handlingDataFresh.value = true;
  endPageLoad();
};
const pageFirstLoadsData = (): boolean =>
  (isNeedsYouView.value && !needsYouDataFresh.value) ||
  (view.value === "stats" && !statsDataFresh.value) ||
  (isHandlingView.value && !handlingDataFresh.value);
// Fires once the view is on screen and has started its own read; the view's "loaded" is what clears it.
watch(pageFirstLoadsData, (pending) => {
  if (pending) beginPageLoad(true);
}, { flush: "post" });
const isSearchView = computed(() => view.value === "search");
const isLibraryEmpty = computed(
  () =>
    isLibraryView.value &&
    !wantlistFilter.value &&
    hasLoadedOnce.value &&
    collectionTotal.value === 0 &&
    !loading.value,
);

// Opening the release that is already open closes its panel.
const closeReview = (): void => {
  reviewReleaseId.value = null;
  reviewMissingTracks.value = false;
  releaseTabTitle.value = null;
  window.history.replaceState(null, "", `${pathForView()}${window.location.search}`);
};

// Sidebar and palette navigation push a new path without popstate; keep the review panel in sync.
const syncReleaseReviewFromLocation = (): void => {
  const compareId = parseReleaseCompareId(window.location.pathname);
  if (compareId !== null) {
    compareReleaseId.value = compareId;
    reviewReleaseId.value = null;
    releaseTabTitle.value ??= releaseTitleFromLists(compareId);
    return;
  }
  compareReleaseId.value = null;
  const missingId = parseReleaseMissingId(window.location.pathname);
  if (missingId !== null) {
    reviewReleaseId.value = missingId;
    reviewMissingTracks.value = true;
    releaseTabTitle.value ??= releaseTitleFromLists(missingId);
    return;
  }
  const releaseId = parseReleaseId(window.location.pathname);
  if (releaseId === null) {
    reviewReleaseId.value = null;
    reviewMissingTracks.value = false;
    releaseTabTitle.value = null;
    return;
  }
  reviewReleaseId.value = releaseId;
  reviewMissingTracks.value = false;
  releaseTabTitle.value ??= releaseTitleFromLists(releaseId);
};

const pathForView = (): string => {
  if (view.value === "needs-you") return pathOfNeedsYouLane(needsYouLane.value);
  if (view.value === "hunt") return pathOfHuntStage(huntStage.value);
  if (view.value === "settings" && showDiagnostics.value) return pathOf("diagnostics");
  return pathOf(view.value);
};

const openReview = (releaseId: number): void => {
  const hit =
    items.value.find((row) => row.releaseId === releaseId) ??
    waitingItems.value.find((row) => row.releaseId === releaseId);
  reviewMissingTracks.value =
    (view.value === "needs-you" && needsYouLane.value === "incomplete_album") || hit?.next.kind === "review";
  reviewReleaseId.value = releaseId;
  window.history.pushState(
    null,
    "",
    reviewMissingTracks.value ? releaseMissingPath(releaseId) : releasePath(releaseId),
  );
  endPageLoad();
};

// What the search queue is doing: the batch running, and how many more are waiting behind it.
const queueLabel = computed(() => {
  const running = queue.value.running;
  if (running) {
    const waiting = queue.value.queued > 0 ? ` · ${queue.value.queued} more waiting in the queue` : "";
    return `Searching ${running.completed} of ${running.total}${waiting}`;
  }
  if (queue.value.queued > 0) return "Starting the next search…";
  return "";
});

// The bulk action the current view can honestly run. A lane whose rows are `candidates_found` cannot be retried
// (retry skips them all), so it re-hunts instead. Handling has no selection at all.
const bulkSelectionAction = computed((): "search" | "retry" | "none" => {
  if (isHandlingView.value || view.value === "settings" || view.value === "help" || view.value === "stats")
    return "none";
  if (isNeedsYouView.value) {
    if (
      needsYouLane.value === "library" ||
      needsYouLane.value === "search_failed" ||
      needsYouLane.value === "download_gave_up"
    ) {
      return "retry";
    }
    // A no-match row was searched once and found nothing; the only thing to run again is the same hunt, with the
    // terms it already has. Retrying there would mean the same call, dressed as "Retrying".
    if (needsYouLane.value === "searched_no_match") return "search";
    return "none";
  }
  return "search";
});

const selectionLabel = computed(() => {
  if (selectedCount.value > 0) return `${selectedCount.value} selected`;
  if (isQueueBusy.value) return queueLabel.value;
  return "";
});

const showCancelBulk = computed(() => {
  const active = bulkWork.value.bulk.active;
  return active !== null && active.done < active.total;
});

const cancelActiveBulkJob = async (): Promise<void> => {
  const jobId = bulkWork.value.bulk.active?.jobId;
  if (jobId === undefined) return;
  try {
    await cancelBulkJob(jobId);
    batchNotice.value = "Stopped the bulk queue.";
    await refreshQueue();
  } catch (error) {
    batchNotice.value = noticeFor(error);
  }
};

// Only ever for something to say: running work, or a selection with an action. A view on its own is not a
// reason -- being on Collection with nothing selected and nothing running drew an empty pill over the page.
const showActivityFooter = computed(() => {
  if (isHuntQueue.value || isSearchView.value) return false;
  if (isBulkWorkBusy.value || isQueueBusy.value) return true;
  if (bulkSelectionAction.value === "none") return false;
  return selectedCount.value > 0;
});

const queueProgressPercent = computed(() => {
  const running = queue.value.running;
  if (running === null || running.total === 0) return 0;
  return Math.min(100, Math.round((running.completed / running.total) * 100));
});

const showQueueProgress = computed(
  () => queue.value.running !== null && queue.value.running.completed < queue.value.running.total,
);

const showBottomDock = computed(
  () =>
    showActivityFooter.value ||
    activeDownloads.value.some((row) => row.status === "downloading" || row.status === "queued"),
);

const bottomDockHeightPx = ref(0);

watch(showBottomDock, (show) => {
  if (!show) bottomDockHeightPx.value = 0;
});

const onBottomDockLayout = (height: number) => {
  bottomDockHeightPx.value = height;
};

const mainColumnStyle = computed(() => {
  if (!showBottomDock.value || bottomDockHeightPx.value <= 0) return undefined;
  return { "--bottom-dock-clearance": `${bottomDockHeightPx.value}px` };
});

// Icon matches the action: a retry is a refresh, a search is a search.
const bulkSelectionIcon = computed((): IconName => {
  if (bulkSelectionAction.value === "retry") return "refresh";
  return isQueueBusy.value ? "plus" : "search";
});

const decadeLabel = (decade: DecadeFilter): string =>
  decade === "unknown" ? "Unknown year" : `${decade}s`;

const decadeKey = (decade: DecadeFilter): string => String(decade);

const visibleDecades = computed(() =>
  DECADE_OPTIONS.map((decade) => ({
    value: decade,
    label: decadeLabel(decade),
    count: decadeCounts.value[decadeKey(decade)] ?? 0,
    active: decadeFilter.value.includes(decade),
  })).filter((option) => option.count > 0 || option.active),
);

// The count behind the "Short albums" tab is a coverage pass over the whole library, so it is asked for only on
// a read that is not narrowed by anything. That covers the first load and the reload after a release is filed,
// which is when the number can have changed; typing a search or picking a facet does not ask for it again.
const isUnfilteredCollectionRead = (): boolean =>
  isLibraryView.value &&
  searchText.value.trim() === "" &&
  decadeFilter.value.length === 0 &&
  genreFilter.value.length === 0 &&
  styleFilter.value.length === 0 &&
  letterFilter.value === "all" &&
  page.value === 1;

const buildQuery = (): ReleasesQuery => {  const query: ReleasesQuery = {
    limit: pageSize.value,
    offset: (page.value - 1) * pageSize.value,
    sort: sortKey.value,
  };
  if (statusFilter.value !== "all") {
    query.status = statusFilter.value;
  } else if (isHuntTransfers.value) {
    query.statuses = TRANSFER_STATUSES;
  } else {
    query.statuses = COLLECTION_STATUSES;
  }
  const q = searchText.value.trim();
  if (q !== "") query.q = q;
  if (decadeFilter.value.length > 0) query.decades = decadeFilter.value;
  if (genreFilter.value.length > 0) query.genres = genreFilter.value;
  if (styleFilter.value.length > 0) query.styles = styleFilter.value;
  if (letterFilter.value !== "all") query.letter = letterFilter.value;
  if (coverageFilter.value === "short") query.coverage = "short";
  if (isLibraryView.value && wantlistFilter.value) query.wantlist = true;
  // Only when no filter is narrowing the list: that is the first load, a reload after a release is filed, and the
  // page a user lands on. A keystroke in the search box or a facet change does not move the count.
  if (isUnfilteredCollectionRead()) query.shortCount = true;
  if (isLibraryView.value && (isFacetsOpen.value || hasActiveFacet.value)) query.facets = true;
  else query.facets = false;
  return query;
};

// A stable identity for a read's query. Two reads of the same page must produce the same key, and a read whose
// filters moved on must not — object key order is the caller's, so the key is built explicitly rather than by
// serializing whatever shape `buildQuery` happened to produce.
const queryKeyOf = (query: ReleasesQuery): string =>
  [
    query.limit,
    query.offset,
    query.sort ?? "",
    query.status ?? "",
    (query.statuses ?? []).join(","),
    query.q ?? "",
    (query.decades ?? []).map(String).join(","),
    (query.genres ?? []).join("|"),
    (query.styles ?? []).join("|"),
    query.letter ?? "",
    query.coverage ?? "",
    query.wantlist === true ? "w" : "",
    query.shortCount === true ? "s" : "",
    query.facets === true ? "f" : "",
  ].join("\u0000");

// The current filter state, for the URL and for "search everything matching".
const currentQuery = (): ListQuery => ({
  q: searchText.value.trim(),
  letter: letterFilter.value,
  decades: decadeFilter.value,
  genres: genreFilter.value,
  styles: styleFilter.value,
  status: statusFilter.value,
  ...(coverageFilter.value === "short" ? { coverage: "short" as const } : {}),
  wantlist: wantlistFilter.value,
  sort: sortKey.value,
  page: page.value,
});

// Replaces the address bar instead of pushing, so typing in the search box does not fill the history (R16).
// Only writes when the string actually changed, which is what keeps a keystroke from adding an entry.
const writeUrl = (): void => {
  // A release has its own address and no filters of its own. Writing the list's URL here would close it.
  if (reviewReleaseId.value !== null || compareReleaseId.value !== null) return;
  const params = new URLSearchParams();
  // The filters belong to the library list. Carrying them to another view put "?wantlist=1" on the Auto page and
  // left it there on the next back-navigation.
  if (view.value !== "library") {
    const baseOnly = pathForView();
    const currentOnly = `${window.location.pathname}${window.location.search}`;
    if (baseOnly !== currentOnly) window.history.replaceState(null, "", baseOnly);
    return;
  }
  const filterSearch = toSearch(currentQuery());
  if (filterSearch.startsWith("?")) {
    const extra = new URLSearchParams(filterSearch.slice(1));
    extra.forEach((value, key) => params.set(key, value));
  }
  const qs = params.toString();
  const basePath = pathForView();
  const next = `${basePath}${qs === "" ? "" : `?${qs}`}`;
  const current = `${window.location.pathname}${window.location.search}`;
  if (next !== current) window.history.replaceState(null, "", next);
};

const syncCanonicalPath = (): void => {
  if (reviewReleaseId.value !== null || compareReleaseId.value !== null || isSetup.value) return;
  const target = preferredCanonicalPath({
    pathname: window.location.pathname,
    view: view.value,
    huntStage: huntStage.value,
    needsYouLane: needsYouLane.value,
    diagnostics: showDiagnostics.value,
  });
  const pathNow = normalizePath(window.location.pathname);
  if (target !== pathNow) {
    window.history.replaceState(null, "", `${target}${window.location.search}`);
  }
};

const showHuntStage = (stage: HuntStage): void => {
  const path = pathOfHuntStage(stage);
  // Leaving Hunt for a stage of it: activate resets the defaults itself, AFTER the view is set. Assigning sortKey
  // and the status tab here first fired their watchers while `view` was still the old one, so they reloaded the old
  // page's list and activate then reloaded the right one — two reads to land on one stage.
  if (view.value !== "hunt") {
    huntStage.value = stage;
    window.history.pushState(null, "", path);
    activate("hunt");
    syncDocumentTitle();
    return;
  }
  applyHuntStageDefaults(stage);
  if (normalizePath(window.location.pathname) !== path) {
    window.history.pushState(null, "", path);
    syncReleaseReviewFromLocation();
  }
  writeUrl();
  syncDocumentTitle();
  void load();
};

// The stage's own toolbar state. Separate from the navigation above so the defaults are written to the view that is
// about to read them, never to the one being left.
const applyHuntStageDefaults = (stage: HuntStage): void => {
  huntStage.value = stage;
  if (stage === "queue") sortKey.value = defaultSortForHuntQueue();
  else if (stage === "transfers") sortKey.value = defaultSortForTransfers();
  if (stage === "transfers" && !TRANSFER_FILTER_STATUSES.has(statusFilter.value)) {
    statusFilter.value = "all";
  }
};

// Not filtered by the toolbar or decades: this is the list of releases still to act on.
// Single-flight: one navigation asks for the queue from loadForView, from the sort reset and from the live refresh,
// and all three land in the same tick. They all want the same page, so they share one read instead of sending three
// (the third always answered with what the first two already had).
let waitingInFlight: Promise<void> | null = null;
let waitingAgain = false;
const loadWaiting = async (): Promise<void> => {
  if (waitingInFlight !== null) {
    waitingAgain = true;
    return waitingInFlight;
  }
  waitingInFlight = (async (): Promise<void> => {
    try {
      const items: ReleaseListItem[] = [];
      let offset = 0;
      let total = 0;
      let huntQueueCounts: ListReleasesResult["huntQueueCounts"];
      let countsSnapshot: ListReleasesResult["counts"] | null = null;
      let collectionSnapshot = 0;
      for (;;) {
        const result = await fetchReleases({
          huntQueue: true,
          limit: WAITING_PAGE_SIZE,
          offset,
          facets: false,
          sort: sortKey.value,
        });
        total = result.total;
        huntQueueCounts = result.huntQueueCounts;
        countsSnapshot = result.counts;
        collectionSnapshot = result.collectionTotal;
        items.push(...result.items);
        offset += result.items.length;
        if (items.length >= total || result.items.length === 0) break;
      }
      waitingItems.value = items;
      waitingTotal.value = total;
      waitingGroupCounts.value = huntQueueCounts;
      counts.value = countsSnapshot;
      collectionTotal.value = collectionSnapshot;
    } catch {
      // The hunt waiting list is auxiliary data; a blip must not paint the Collection banner red.
    } finally {
      waitingLoaded.value = true;
    }
  })();
  try {
    await waitingInFlight;
  } finally {
    waitingInFlight = null;
  }
  // A caller that arrived while this read was running asked for the newest data, not the copy it had when it
  // asked: run once more, and only once.
  if (waitingAgain) {
    waitingAgain = false;
    await loadWaiting();
  }
};

// Only the newest request may write the list, so a slow earlier page cannot overwrite a newer filter.
let latestRequest = 0;

type LoadOptions = { background?: boolean };

// Loads the current page of the list.
const load = async (options?: LoadOptions): Promise<void> => {
  const requestId = ++latestRequest;
  const showLoading = options?.background !== true;
  if (showLoading) loading.value = true;
  errorMessage.value = null;
  // The query this read was started for. A read that lands after the filters moved on is describing a page nothing
  // on screen asks for any more: applying it wrote an empty page over a full one (clearing a status tab that had
  // matched nothing left the list stuck at "0 matching" until a reload), and its empty answer was then remembered
  // under an ETag, so every later conditional read for that URL was a 304.
  const query = buildQuery();
  const queryKey = queryKeyOf(query);
  try {
    // Every read asks conditionally: an untouched page answers 304 with no body instead of ~100 KB, and that is the
    // case the app hits most (a live refresh, a page switch back to a list that has not moved). A changed list still
    // arrives in full, because the request only says "the tag is X", never "only send what changed".
    const fetched = await fetchReleasesIfChanged(query);
    // The filters can move while this read is in flight (a keystroke, then its 250 ms debounce, then this answer).
    // A late answer describes a page nothing on screen asks for any more; applying it put an empty page over a full
    // list. The key is compared again here, not only below, because this is the read that owns `items`.
    if (requestId !== latestRequest) return;
    if (queryKeyOf(buildQuery()) !== queryKey) return;
    if (!fetched.changed) {
      hasLoadedOnce.value = true;
      return;
    }
    const result = fetched.value;
    items.value = result.items;
    total.value = result.total;
    counts.value = result.counts;
    decadeCounts.value = result.decadeCounts;
    genreCounts.value = result.genreCounts;
    styleCounts.value = result.styleCounts;
    collectionTotal.value = result.collectionTotal;
    wantlistTotal.value = result.wantlistTotal ?? 0;
    if (result.wantlistCounts !== undefined) wantlistCounts.value = result.wantlistCounts;
    shortAlbumCount.value = result.shortAlbumCount ?? null;
    // A status change can shrink the list past the current page. Jump to the last page instead.
    if (result.items.length === 0 && page.value > totalPages.value) {
      page.value = totalPages.value;
      await load(options);
    }
  } catch (error) {
    if (requestId === latestRequest) errorMessage.value = errorMessageFor(error);
  } finally {
    if (requestId === latestRequest) {
      if (showLoading) loading.value = false;
      hasLoadedOnce.value = true;
    }
  }
};

let pageLoadSeq = 0;
// What the page on screen has to read. One list, so a navigation cannot ask for the same read twice: the queue tab
// renders loadWaiting's rows, the library list renders load's, and the other views fetch their own.
const loadForView = async (): Promise<void> => {
  if (isNeedsYouView.value) refreshToken.value += 1;
  if (isHuntQueue.value) await loadWaiting();
  else await load();
};
const startPageLoad = (): void => {
  if (view.value === "settings") return;
  const seq = ++pageLoadSeq;
  pageLoading.value = true;
  beginPageLoad();
  void loadForView().finally(() => {
    if (seq !== pageLoadSeq) return;
    pageLoading.value = false;
    endPageLoad();
  });
};

const goToPage = (next: number): void => {
  page.value = next;
  writeUrl();
  scrollListToTop();
  startPageLoad();
};

// Any change to what is listed starts again from the first page.
const resetToFirstPage = (): void => {
  page.value = 1;
  writeUrl();
  scrollListToTop();
  startPageLoad();
};

const debouncedReset = useDebounceFn(resetToFirstPage, 250);

// The scope is part of "what is listed", so crossing between Collection and Wantlist starts again from page one,
// like a status tab. Every route into either view already calls startPageLoad through activate (nav, back/forward,
// palette, page summary), which reads the list with the new scope. This watcher therefore only resets the page
// number: reloading here as well sent the library list twice for one navigation.
watch(
  () => view.value,
  (next, previous) => {
    if (next === previous) return;
    if (!isLibraryView.value || (previous !== "library" && previous !== "wantlist")) return;
    if (next !== "library" && next !== "wantlist") return;
    page.value = 1;
    writeUrl();
    scrollListToTop();
  },
);

// The rest of the list's filters reload on any change, independently of the scope.
watch(
  [statusFilter, coverageFilter, decadeFilter, genreFilter, styleFilter, letterFilter, pageSize],
  resetToFirstPage,
);
// startPageLoad already reloads the queue tab (loadWaiting) or the library list; asking for the queue again here
// sent the waiting list twice per sort change.
watch(sortKey, () => {
  page.value = 1;
  writeUrl();
  scrollListToTop();
  // A sort is a filter on the list this page shows. Views that read their own rows do not reload from here: a
  // sort assigned while a panel covers the list would otherwise fetch a page nothing renders.
  if (view.value === "settings" || isSearchView.value || isHandlingView.value || view.value === "stats") return;
  startPageLoad();
  refreshToken.value += 1;
});
watch(searchText, () => debouncedReset());

// The address bar follows the page number too, including the jump to the last page in load().
watch(page, () => writeUrl());

const toggleDecade = (decade: DecadeFilter): void => {
  decadeFilter.value = decadeFilter.value.includes(decade)
    ? decadeFilter.value.filter((value) => value !== decade)
    : [...decadeFilter.value, decade];
};

const clearDecades = (): void => {
  decadeFilter.value = [];
};

// Genres and styles differ only in which ref and count map they read, so one pair of handlers serves both.
type TagFacet = "genre" | "style";

const toggleTag = (facet: TagFacet, value: string): void => {
  const target = facet === "genre" ? genreFilter : styleFilter;
  target.value = target.value.includes(value)
    ? target.value.filter((item) => item !== value)
    : [...target.value, value];
  // A style only means something inside the chosen genres, so changing them drops a stale style selection.
  if (facet === "genre") styleFilter.value = [];
};

const clearTags = (facet: TagFacet): void => {
  (facet === "genre" ? genreFilter : styleFilter).value = [];
};

const optionList = (
  counts: Record<string, number>,
  selected: readonly string[],
  limit: number,
): { value: string; count: number; active: boolean }[] =>
  Object.entries(counts)
    .map(([value, count]) => ({ value, count, active: selected.includes(value) }))
    .filter((option) => option.count > 0 || option.active)
    .sort((a, b) => (a.active === b.active ? b.count - a.count : a.active ? -1 : 1))
    .filter((option, index) => index < limit || option.active);

// Genres: the 14 most common, so the row stays two lines.
const GENRE_ROW_LIMIT = 14;
const visibleGenres = computed(() => optionList(genreCounts.value, genreFilter.value, GENRE_ROW_LIMIT));

// Styles: there are ~200, far too many to list. The row only appears once a genre is picked, and then shows the
// styles that actually occur inside that selection, which is the useful narrowing.
const STYLE_ROW_LIMIT = 20;
const visibleStyles = computed(() =>
  genreFilter.value.length === 0 ? [] : optionList(styleCounts.value, styleFilter.value, STYLE_ROW_LIMIT),
);

const listSortOptions = computed(() => {
  if (isLibraryView.value) return sortOptionsForLibrary();
  if (isHuntTransfers.value) return sortOptionsForTransfers(statusFilter.value);
  if (isHuntQueue.value) return sortOptionsForHuntQueue();
  if (isNeedsYouView.value) return sortOptionsForNeedsYou(needsYouLane.value);
  return sortOptionsForLibrary();
});

// The Library's status tabs: the whole collection, what is still untouched, and what is on disk.
const COLLECTION_TABS: { value: ReleaseStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "not_searched", label: "Never hunted" },
  { value: "downloaded", label: "In library" },
];

// The Wantlist page uses the same three tabs in the same places — same design, same facets, same columns — but the
// wording says what a want is: something to hunt, and something that is or is not on disk yet.
const WANTLIST_TABS: { value: ReleaseStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "not_searched", label: "Not hunted" },
  { value: "downloaded", label: "On disk" },
];

const statusTabs = computed(() => (wantlistFilter.value ? WANTLIST_TABS : COLLECTION_TABS));

const pickLetter = (letter: string): void => {
  letterFilter.value = letter;
};

const COLLECTION_FACETS_OPEN_KEY = "discogs_slskd.collection_facets_open";

const readCollectionFacetsOpen = (): boolean => {
  if (typeof sessionStorage === "undefined") return false;
  return sessionStorage.getItem(COLLECTION_FACETS_OPEN_KEY) === "1";
};

// The facet rows fold away by default: they are for narrowing, and the status tabs already carry the common case.
// Open/closed is session storage; active filters stay visible via hasActiveFacet even when this is closed.
const isFacetsOpen = ref(readCollectionFacetsOpen());

const libraryFacetFilter = (): SelectionFilter => {
  const filter: SelectionFilter = {};
  const q = searchText.value.trim();
  if (q !== "") filter.q = q;
  if (statusFilter.value !== "all") filter.status = statusFilter.value;
  if (wantlistFilter.value) filter.wantlist = true;
  if (decadeFilter.value.length > 0) filter.decades = [...decadeFilter.value];
  if (genreFilter.value.length > 0) filter.genres = [...genreFilter.value];
  if (styleFilter.value.length > 0) filter.styles = [...styleFilter.value];
  if (letterFilter.value !== "all") filter.letter = letterFilter.value;
  return filter;
};

const loadLibraryFacetCounts = async (): Promise<void> => {
  try {
    const result = await fetchFacetSummary(libraryFacetFilter());
    decadeCounts.value = result.decadeCounts;
    genreCounts.value = result.genreCounts;
    styleCounts.value = result.styleCounts;
  } catch {
    // Facet strip can stay empty; list rows still loaded.
  }
};

watch(isFacetsOpen, (open) => {
  if (typeof sessionStorage === "undefined") return;
  if (open) sessionStorage.setItem(COLLECTION_FACETS_OPEN_KEY, "1");
  else sessionStorage.removeItem(COLLECTION_FACETS_OPEN_KEY);
  if (open && isLibraryView.value) void loadLibraryFacetCounts();
});
// A facet row is never hidden while it holds a selection, so a filter can always be seen and cleared.
const hasActiveFacet = computed(
  () =>
    decadeFilter.value.length > 0 ||
    genreFilter.value.length > 0 ||
    styleFilter.value.length > 0 ||
    letterFilter.value !== "all",
);

const facetCount = computed(
  () =>
    decadeFilter.value.length +
    genreFilter.value.length +
    styleFilter.value.length +
    (letterFilter.value === "all" ? 0 : 1),
);

const filterSummary = computed(() => {
  // The wantlist is reported beside the record total and never folded into it: a want is not a record you hold.
  const wanted = wantlistTotal.value > 0 ? ` · ${wantlistTotal.value.toLocaleString()} wanted` : "";
  const records = wantlistFilter.value
    ? `${total.value.toLocaleString()} on your wantlist`
    : `${total.value.toLocaleString()} of ${collectionTotal.value.toLocaleString()} records`;
  if (!hasActiveFacet.value) return `${records}${wanted}`;
  return `${facetCount.value} filter${facetCount.value === 1 ? "" : "s"} · ${records}${wanted}`;
});

const clearAllFilters = (): void => {
  decadeFilter.value = [];
  genreFilter.value = [];
  styleFilter.value = [];
  letterFilter.value = "all";
};

// The empty result also offers to drop the search box and the status tab, which the facet row's own button leaves.
const clearSearchAndFilters = (): void => {
  clearAllFilters();
  searchText.value = "";
  statusFilter.value = "all";
};

const toggleSelect = (releaseId: number): void => {
  const next = new Set(selected.value);
  if (next.has(releaseId)) {
    next.delete(releaseId);
  } else {
    next.add(releaseId);
  }
  selected.value = next;
};

// A toggle: the second click on the same page's rows takes them back out, and leaves other pages' picks alone.
const selectAll = (releaseIds: number[]): void => {
  const allSelected = releaseIds.every((releaseId) => selected.value.has(releaseId));
  selected.value = allSelected
    ? new Set([...selected.value].filter((releaseId) => !releaseIds.includes(releaseId)))
    : new Set([...selected.value, ...releaseIds]);
};

const clearSelection = (): void => {
  selected.value = new Set();
};

// "All" means the whole collection now that no good match lives here too, so the badge is the total.
const countFor = (status: ReleaseStatus | "all"): number =>
  status === "all" ? collectionTotal.value : (counts.value?.[status] ?? 0);

// What the status tabs and the summary strip read: the wantlist's own split while the scope is on, the
// collection's otherwise. Keeping them apart is what stops "170 Records" sitting above four rows.
const scopeCountFor = (status: ReleaseStatus | "all"): number =>
  wantlistFilter.value
    ? status === "all"
      ? wantlistTotal.value
      : (wantlistCounts.value?.[status] ?? 0)
    : countFor(status);

// Single-flight like loadWaiting: the navigation's own shell read and the live refresh that follows it ask for the
// same transfer list in the same tick, and the second request only repeats the first.
let activeDownloadsInFlight: Promise<void> | null = null;
const loadActiveDownloads = async (): Promise<void> => {
  if (activeDownloadsInFlight !== null) return activeDownloadsInFlight;
  activeDownloadsInFlight = (async (): Promise<void> => {
    activeDownloadsLoading.value = true;
    try {
      activeDownloads.value = await fetchActiveDownloads();
      activeDownloadsError.value = null;
    } catch (error) {
      activeDownloadsError.value = errorMessageFor(error);
    } finally {
      activeDownloadsLoading.value = false;
    }
  })();
  try {
    await activeDownloadsInFlight;
  } finally {
    activeDownloadsInFlight = null;
  }
};

// Active first: the default tab, and the only one that matters while something is moving.
const DOWNLOAD_TABS: { value: ReleaseStatus | "all"; label: string; icon: IconName; tone: StatusTone }[] = [
  { value: "all", label: "Active", icon: "download", tone: "neutral" },
  { value: "queued", label: "Queued", icon: STATUS_ICONS.queued, tone: STATUS_TONES.queued },
  { value: "downloading", label: "Downloading", icon: STATUS_ICONS.downloading, tone: STATUS_TONES.downloading },
  { value: "failed", label: "Failed", icon: STATUS_ICONS.failed, tone: STATUS_TONES.failed },
];

// Tab counts follow collection status totals so they stay right when the list is paginated off-screen.
const downloadTabCount = (value: ReleaseStatus | "all"): number =>
  value === "all" ? countFor("queued") + countFor("downloading") : countFor(value);

const emptyDownloadsMessage = computed(() => {
  if (statusFilter.value === "queued") return "Nothing is waiting to start.";
  if (statusFilter.value === "downloading") return "Nothing is downloading right now.";
  if (statusFilter.value === "failed") return "Nothing has stopped. Every download either finished or is still going.";
  // The same number the Failed tab shows, so the two cannot disagree.
  if (failedCount.value > 0) {
    const noun = failedCount.value === 1 ? "release" : "releases";
    return `Downloads you start will show up here. ${failedCount.value} ${noun} stopped; open the Failed tab to deal with them.`;
  }
  return "Downloads you start will show up here. Finished albums are in your library.";
});

// Cancelling from the table needs the release id, which the row already has.
const cancelTransferAction = (releaseId: number): Promise<void> => cancelDownloadAction(releaseId);

const downloadsTotal = computed(() => TRANSFER_STATUSES.reduce((sum, status) => sum + countFor(status), 0));
// The rail badge counts what is actually moving. Failures have their own destinations (Needs you, Handling), so
// counting them here made the badge disagree with both the page title and the Failed tab (R32).
const activeDownloadsTotal = computed(
  () => activeDownloads.value.filter((row) => row.status !== "failed").length,
);
// The badge counts failures only, like the Monitor chip's "Failed". The Failed page also lists no-good-match
// releases, and its own subtitle breaks that count down, so a badge of 16 and a page of 66 rows reads correctly.
const failedCount = computed(() => countFor("failed"));
const needsYouCount = computed(() => inboxCounts.value.needsYou);
const handlingCount = computed(() => inboxCounts.value.handling);

const huntCount = computed(() => waitingTotal.value + activeDownloadsTotal.value);

const autoHuntPhase = ref<AutoHuntPhase>("off");

// Where a diagnostics report is emailed. One constant, so changing the address is one edit.
const DIAGNOSTICS_EMAIL = "contact@maxencerobinet.fr";

let autoHuntInFlight: Promise<void> | null = null;
const loadAutoHuntStatus = async (): Promise<void> => {
  // AutoHuntView already loads the full snapshot on /hunt/auto; skip duplicate GET /api/auto-hunt.
  if (isHuntAuto.value) return;
  if (autoHuntInFlight !== null) return autoHuntInFlight;
  autoHuntInFlight = (async (): Promise<void> => {
    try {
      const status = await fetchAutoHunt();
      autoHuntPhase.value = status.phase;
    } catch {
      autoHuntPhase.value = "off";
    }
  })();
  try {
    await autoHuntInFlight;
  } finally {
    autoHuntInFlight = null;
  }
};

// Bumped whenever statuses may have changed, so views that keep their own list reload.
const refreshToken = ref(0);

// Reloads both lists and the counts. Used after actions that change statuses.
const loadInboxCounts = async (): Promise<void> => {
  try {
    inboxCounts.value = await fetchInboxCounts();
  } catch {
    // Counts recover on the next refresh.
  }
};

// Everything except the list. The list belongs to exactly one loader (loadForView): activate and startPageLoad already
// call it, and asking for it here as well sent the same URL to the server twice per navigation — two identical reads,
// two payloads, and every view's own onMounted arriving after a `refreshToken` bump that had already reloaded it.
const refreshShell = async (): Promise<void> => {
  // Not forced: this runs on every navigation, and an unforced disk read is answered from the server's cached
  // free-space read instead of statting the volumes again. Forced, one navigation cost a statfs plus a readdir of
  // each network volume on the server's single thread, which held every other request on the page behind it.
  await Promise.all([loadActiveDownloads(), loadInboxCounts(), loadAutoHuntStatus(), loadVolumePaths()]);
};

const refreshAll = async (): Promise<void> => {
  refreshToken.value += 1;
  await Promise.all([loadForView(), refreshShell()]);
};
const releaseTitleFromLists = (releaseId: number): string | null => {
  const hit =
    items.value.find((row) => row.releaseId === releaseId) ??
    waitingItems.value.find((row) => row.releaseId === releaseId);
  return hit === undefined ? null : `${hit.artist} — ${hit.title}`;
};

const viewTitle = computed(() => {
  if (isSetup.value) return "Setup";
  if (compareReleaseId.value !== null) {
    return `Compare · ${releaseTabTitle.value ?? releaseTitleFromLists(compareReleaseId.value) ?? "Release"}`;
  }
  if (reviewReleaseId.value !== null) {
    if (reviewMissingTracks.value) {
      return `Missing tracks · ${releaseTabTitle.value ?? releaseTitleFromLists(reviewReleaseId.value) ?? "Release"}`;
    }
    return releaseTabTitle.value ?? releaseTitleFromLists(reviewReleaseId.value) ?? "Release";
  }
  if (view.value === "needs-you") return needsYouLaneLabel(needsYouLane.value);
  if (view.value === "hunt") return HUNT_STAGE_LABELS[huntStage.value];
  // Diagnostics lives under Settings but is its own destination in the rail, so the tab says which one is open.
  if (view.value === "settings" && showDiagnostics.value) return "Diagnostics";
  return VIEW_TITLES[view.value];
});
const syncDocumentTitle = (): void => {
  document.title = `${viewTitle.value} · darksoulseek`;
};
// The tab title follows the page, so several open pages are told apart. Watching the title rather than the view
// catches the destinations that share one: Diagnostics and Settings are both view "settings".
watch(viewTitle, () => syncDocumentTitle(), { immediate: true });
watch(needsYouLane, () => {
  if (view.value === "needs-you") syncDocumentTitle();
});
watch(huntStage, () => {
  if (view.value === "hunt") syncDocumentTitle();
});

// KPI strip under the title — Library keeps its strip above the list; other views use the header.
const headerPageSummary = computed((): PageSummaryItem[] => {
  if (view.value === "handling") {
    const total = handlingCount.value;
    return total > 0 ? [{ label: "Auto-retrying", value: total, icon: "refresh", tone: "waiting" }] : [];
  }
  if (isHuntQueue.value && queue.value.running === null) {
    if (queue.value.queued > 0) {
      return [{ label: "Starting next search", value: queue.value.queued, icon: "clock", tone: "waiting" }];
    }
    const c = inboxCounts.value;
    const items: PageSummaryItem[] = [];
    if (c.contested > 0) {
      items.push({
        label: "Sources disagree",
        value: c.contested,
        icon: "sliders",
        tone: "attention",
        target: { view: "needs-you", lane: "contested" },
      });
    }
    if (c.below_floor > 0) {
      items.push({
        label: "Under your floor",
        value: c.below_floor,
        icon: "minus-circle",
        tone: "attention",
        target: { view: "needs-you", lane: "below_floor" },
      });
    }
    return items;
  }
  return [];
});

const showNeedsYouLane = (lane: InboxLane): void => {
  // A selection belongs to the lane it was made in: the rows behind it are gone from the list, so the footer
  // would count ids nothing can act on.
  if (lane !== needsYouLane.value) clearSelection();
  // Switching lanes is a page switch, and these are raised before the refs change so the template repaints once:
  // the skeleton comes up in the same frame the old rows leave.
  needsYouDataFresh.value = false;
  needsYouLane.value = lane;
  sortKey.value = defaultSortForNeedsYou(lane);
  page.value = 1;
  const path = pathOfNeedsYouLane(lane);
  if (view.value !== "needs-you") {
    window.history.pushState(null, "", path);
    activate("needs-you");
    syncDocumentTitle();
    return;
  }
  if (normalizePath(window.location.pathname) !== path) {
    window.history.pushState(null, "", path);
    syncReleaseReviewFromLocation();
  }
  // Moving between lanes used to swap the lane and nothing else: NeedsYouView kept the previous lane's rows on
  // screen until its own read landed, which is the "old list still there" on a page switch. The view now watches
  // its own lane, clears its rows and reads again, so this only refreshes what the shell itself shows.
  // Only what this page shows is reloaded. refreshAll also re-reads the library list, which this page never
  // renders and which is the slowest read in the app: it was holding the switch open long after the lane arrived.
  inboxItems.value = [];
  inboxLaneTotal.value = 0;
  void Promise.all([loadInboxCounts(), loadWaiting(), loadActiveDownloads(), loadAutoHuntStatus()]);
  syncDocumentTitle();
};

const showNeedsYouDefault = (): void => {
  showNeedsYouLane(defaultNeedsYouLane(inboxCounts.value));
};

const onPageSummaryActivate = (item: PageSummaryItem): void => {
  if (item.target?.view === "needs-you") showNeedsYouLane(item.target.lane);
};

const pageSummary = computed((): PageSummaryItem[] => {
  if (!isLibraryView.value) return [];
  // In the wantlist scope the strip describes what is listed, not the collection. Mixing the two is how "170
  // Records" ends up sitting above four rows.
  if (wantlistFilter.value) {
    return [
      { label: "On your wantlist", value: wantlistTotal.value, icon: "bookmark", tone: "active" },
      { label: "On disk", value: scopeCountFor("downloaded"), icon: STATUS_ICONS.downloaded, tone: STATUS_TONES.downloaded },
      { label: "To hunt", value: scopeCountFor("not_searched"), icon: STATUS_ICONS.not_searched, tone: "waiting" },
    ];
  }
  return [
    { label: "Records", value: collectionTotal.value, icon: "library", tone: "active" },
    { label: "In library", value: countFor("downloaded"), icon: STATUS_ICONS.downloaded, tone: STATUS_TONES.downloaded },
    { label: "Never hunted", value: countFor("not_searched"), icon: STATUS_ICONS.not_searched, tone: "waiting" },
  ];
});

const huntBatchLabel = computed(() => {
  const running = queue.value.running;
  if (!isHuntQueue.value || running === null) return null;
  return `Batch ${running.completed} of ${running.total}`;
});

const gapScoutHeaderBadge = computed(() => {
  if (!isNeedsYouView.value || needsYouLane.value !== "incomplete_album") return null;
  return gapScoutStatus.headerBadge.value;
});

// Reads the queue. When the queue drains, the lists reload so the new statuses show.
const refreshWorkQueue = async (): Promise<void> => {
  bulkWork.value = await fetchWorkQueue();
  queue.value = bulkWork.value.search;
};

const refreshQueue = async (): Promise<void> => {
  const wasBusy = isQueueBusy.value || isBulkWorkBusy.value;
  try {
    await refreshWorkQueue();
  } catch (error) {
    batchNotice.value = noticeFor(error);
    return;
  }
  if (wasBusy && !isQueueBusy.value && !isBulkWorkBusy.value) await refreshAll();
};

const followQueue = (): void => {
  void refreshQueue();
};

// Shared by every way of starting a search. Returns true when the request was accepted.
const runStart = async (start: () => Promise<StartBatchResponse>): Promise<boolean> => {
  if (isStartingBatch.value) return false;

  isStartingBatch.value = true;
  batchNotice.value = null;
  try {
    const started = await start();
    const notes: string[] = [];
    if (started.skipped.length > 0) {
      const count = started.skipped.length;
      notes.push(`${count} ${count === 1 ? "was" : "were"} skipped (already queued, downloading, or in your library).`);
    }
    if (started.batchesAhead > 0) {
      notes.push(`${started.batchesAhead} ${started.batchesAhead === 1 ? "hunt is" : "hunts are"} ahead of this one.`);
    }
    batchNotice.value = notes.length > 0 ? notes.join(" ") : null;
    followQueue();
    // The accepted releases now read "Queued for search", so show that without waiting for the next tick.
    await refreshAll();
    return true;
  } catch (error) {
    batchNotice.value = noticeFor(error);
    return false;
  } finally {
    isStartingBatch.value = false;
  }
};

const searchReleases = (releaseIds: number[]): Promise<boolean> =>
  releaseIds.length === 0 ? Promise.resolve(false) : runStart(() => startBatch(releaseIds));

// Searches one release with the terms the user typed. Used from the Failed view and No good match rows.
const searchManually = async (releaseId: number, query: string): Promise<void> => {
  if (await runStart(() => startReleaseSearch(releaseId, query))) {
    // Searched on its own, so it no longer belongs to the bulk selection.
    const next = new Set(selected.value);
    next.delete(releaseId);
    selected.value = next;
  }
};

const searchSelected = async (): Promise<void> => {
  const releaseIds = selectedBulkPartition.value.eligible;
  if (releaseIds.length === 0) return;
  if (await searchReleases(releaseIds)) {
    selected.value = new Set();
  }
};

// The Failed view runs the same bulk search, but its releases are already searched once, so the label says so.
const searchSelectedLabel = computed(() => {
  const blocked = selectedBulkPartition.value.blocked.length;
  const busySuffix = blocked > 0 ? ` (${blocked} busy)` : "";
  if (bulkSelectionAction.value === "retry") {
    const eligible = selectedBulkPartition.value.eligible.length;
    if (blocked > 0) return `Retry ${eligible} selected${busySuffix}`;
    return "Retry selected";
  }
  const huntLabel = isQueueBusy.value ? "Add to queue" : "Hunt selected";
  if (blocked > 0) {
    const eligible = selectedBulkPartition.value.eligible.length;
    return `${huntLabel} · ${eligible}${busySuffix}`;
  }
  return huntLabel;
});

const bulkPrimaryDisabled = computed(
  () => selectedCount.value === 0 || isStartingBatch.value || selectedBulkPartition.value.eligible.length === 0,
);

const searchRow = (releaseId: number): Promise<boolean> => searchReleases([releaseId]);

// A manual search was accepted: the release may be new, so the collection counts and the queue both need a read.
const manualSearchStarted = (): void => {
  void refreshAll();
  followQueue();
};

// The filter the server should resolve, mirroring buildQuery without paging or sorting.
const batchFilter = (): BatchFilter => {
  const filter: BatchFilter = {};
  if (statusFilter.value !== "all") {
    filter.status = statusFilter.value;
  } else {
    filter.statuses = COLLECTION_STATUSES;
  }
  const q = searchText.value.trim();
  if (q !== "") filter.q = q;
  if (decadeFilter.value.length > 0) filter.decades = decadeFilter.value;
  if (genreFilter.value.length > 0) filter.genres = genreFilter.value;
  if (styleFilter.value.length > 0) filter.styles = styleFilter.value;
  if (letterFilter.value !== "all") filter.letter = letterFilter.value;
  return filter;
};

// Queues everything the current filter matches, not only the visible page (R24).
const searchAllMatching = async (): Promise<void> => {
  if (await runStart(() => startBatchByFilter(batchFilter()))) clearSelection();
};

// One button, whole collection. A hunt that size runs for hours and cannot be undone in one click, so ask first —
// but only when it is big enough that the user could not have meant it by accident.
const BIG_HUNT = 50;
const confirmHuntAll = async (): Promise<void> => {
  const count = total.value;
  if (
    count > BIG_HUNT &&
    !window.confirm(
      `Queue ${count.toLocaleString()} releases for search? They will be hunted one batch at a time, which takes a while.`,
    )
  ) {
    return;
  }
  await searchAllMatching();
};

// Takes releases out of the search. They go back to the collection, and the waiting list reloads.
const isRemoving = ref(false);
const removeFromSearchAction = async (releaseIds: number[]): Promise<void> => {
  if (isRemoving.value || releaseIds.length === 0) return;
  isRemoving.value = true;
  batchNotice.value = null;
  try {
    const result = await removeFromSearch(releaseIds);
    const notes: string[] = [];
    if (result.removed.length > 0) {
      notes.push(`${result.removed.length} back in your collection.`);
    }
    if (result.skipped.length > 0) {
      notes.push(`${result.skipped.length} could not be removed because they had already moved on.`);
    }
    batchNotice.value = notes.length > 0 ? notes.join(" ") : null;
  } catch (error) {
    batchNotice.value = noticeFor(error);
  } finally {
    isRemoving.value = false;
    await refreshAll();
  }
};

const applyEnqueueBulk = (result: EnqueueBulkResult): void => {
  if (result.kind === "nothing_eligible") {
    batchNotice.value = result.skipped.length > 0 ? skippedNote(result.skipped).trim() || "Nothing to queue." : "Nothing to queue.";
    return;
  }
  const count = result.accepted.length;
  const plural = count === 1 ? "release" : "releases";
  batchNotice.value = `Queued ${count} ${plural}.${skippedNote(result.skipped)}`;
  void refreshQueue();
};

const skippedNote = (skipped: SkippedRelease[]): string => {
  const [first] = skipped;
  if (first === undefined) return "";
  return skipped.length === 1 ? ` One was skipped: ${first.reason}` : ` ${skipped.length} were skipped, the first because ${first.reason}`;
};

const noticeFor = errorMessageFor;

// The resolution dialog, for a release whose sources disagree. Queuing a choice in it closes it.
const openResolution = (releaseId: number): void => {
  compareReleaseId.value = releaseId;
  releaseTabTitle.value = releaseTitleFromLists(releaseId);
  window.history.pushState(null, "", releaseComparePath(releaseId));
};

const finishResolution = (): void => {
  compareReleaseId.value = null;
  releaseTabTitle.value = null;
  window.history.replaceState(null, "", `${pathForView()}${window.location.search}`);
  void refreshAll();
};

// The choice was queued: say so, then refresh the list the release left.
const onResolutionQueued = (): void => {
  batchNotice.value = "Downloading the source you picked.";
  finishResolution();
};

// Every source, with per-track ticking: the panel. The dialog only compares the top three.
const showAllCandidates = (): void => {
  const releaseId = compareReleaseId.value;
  if (releaseId === null) return;
  compareReleaseId.value = null;
  reviewReleaseId.value = releaseId;
  window.history.replaceState(null, "", releasePath(releaseId));
};

const downloadBest = async (releaseIds?: number[]): Promise<void> => {
  batchNotice.value = null;
  try {
    applyEnqueueBulk(await queueBestCandidates(releaseIds));
  } catch (error) {
    batchNotice.value = noticeFor(error);
  }
};

const downloadBestRelease = async (releaseId: number): Promise<void> => {
  batchNotice.value = null;
  try {
    applyEnqueueBulk(await queueBestCandidates([releaseId], true));
  } catch (error) {
    batchNotice.value = noticeFor(error);
  }
};

const retryReleasesAction = async (releaseIds: number[]): Promise<void> => {
  if (releaseIds.length === 0) return;
  batchNotice.value = null;
  try {
    const result = await retryReleases(releaseIds);
    applyEnqueueBulk(result);
    if (result.kind === "enqueued") {
      const skipIds = new Set(result.skipped.map((release) => release.releaseId));
      const accepted = new Set(result.accepted);
      selected.value = new Set(
        [...selected.value].filter((id) => !accepted.has(id) || skipIds.has(id)),
      );
    }
  } catch (error) {
    batchNotice.value = noticeFor(error);
  }
};

const retryInboxLaneAction = async (lane: RetryableInboxLane): Promise<void> => {
  batchNotice.value = null;
  try {
    applyEnqueueBulk(await retryInboxLane(lane));
  } catch (error) {
    batchNotice.value = noticeFor(error);
  }
};

// "Searched, no match" is exactly status = no_good_match, so the server can resolve the whole lane from a filter
// and queue it as one batch — waves of batch_size, sharing search slots — instead of one batch per row.
const huntLaneAction = async (lane: InboxLane): Promise<void> => {
  if (lane !== "searched_no_match") return;
  await runStart(() => startBatchByFilter({ status: "no_good_match" }));
};

const retryRow = (releaseId: number): Promise<void> => retryReleasesAction([releaseId]);

// The Waiting view's "Search again": below-floor releases searched from scratch, for sources that appeared since.
// It is the same bulk search the Collection uses; candidates_found is already a searchable status.
const searchAgainAction = async (releaseIds: number[]): Promise<void> => {
  await searchReleases(releaseIds);
};

// The Failed view retries its selection. Every other view searches it.
const runSelected = (): Promise<void> => {
  switch (bulkSelectionAction.value) {
    case "retry":
      return retryReleasesAction(selectedBulkPartition.value.eligible);
    case "search":
      return searchSelected();
    case "none":
      return Promise.resolve();
    default: {
      const _exhaustive: never = bulkSelectionAction.value;
      return Promise.resolve(_exhaustive);
    }
  }
};

// Cancels the files still waiting or transferring for one release. Files already downloaded stay.
const isCancelling = ref(false);
const cancelDownloadAction = async (releaseId: number): Promise<void> => {
  if (isCancelling.value) return;
  isCancelling.value = true;
  batchNotice.value = null;
  try {
    const result = await cancelDownloads(releaseId);
    batchNotice.value = `Stopped ${result.cancelled} ${result.cancelled === 1 ? "track" : "tracks"}.`;
  } catch (error) {
    batchNotice.value = noticeFor(error);
  } finally {
    isCancelling.value = false;
    await refreshAll();
  }
};

const pickStatus = (status: ReleaseStatus | "all"): void => {
  statusFilter.value = status;
  // Choosing a status tab is choosing the whole of it, so the coverage narrowing drops away. The "N short" tab
  // below sets both itself.
  coverageFilter.value = undefined;
};

// Switching between the two Library pages is a view change, and `activate` resets the status tab and page for it.
// The reload comes from the route watcher below, the same path every other destination uses.

const pickShortAlbums = (): void => {
  statusFilter.value = "downloaded";
  coverageFilter.value = "short";
};

const pickSort = (sort: SortKey): void => {
  sortKey.value = sort;
};

// Switching views resets the status tab, the selection and the page, and the address bar follows.
// `restore` is for back, forward and a cold load: the filters have just been read out of the URL, so the reset a
// nav click wants would throw them away and writeUrl would then erase them from the address bar too.
// `keepList` is for switching lanes inside Needs you, which swaps the lane rather than the route: the list there is
// already the empty one the lane change produced, and a skeleton would cover rows that are about to be replaced
// anyway.
const activate = (next: AppView, restore = false, keepList = false): void => {
  syncReleaseReviewFromLocation();
  if (next === "diagnostics") {
    showDiagnostics.value = true;
    next = "settings";
  } else if (next === "settings") {
    showDiagnostics.value = restore ? diagnosticsFromPath(window.location.pathname) : false;
  } else {
    showDiagnostics.value = false;
  }
  if (next === view.value && next !== "hunt") return;
  view.value = next;
  clearSelection();
  // The view's defaults are written BEFORE the load, not after it. A sort assigned below used to fire the sortKey
  // watcher, which started a second load — and did it against the old view's loader, so landing on Hunt read the
  // whole collection list instead of the queue. One assignment, then one read.
  if (!restore) {
    statusFilter.value = "all";
    coverageFilter.value = undefined;
    page.value = 1;
    // Both Library pages are the same list in two scopes, so they share the default sort.
    if (next === "library" || next === "wantlist") sortKey.value = "artist";
    else if (next === "hunt") {
      if (huntStage.value === "queue") sortKey.value = defaultSortForHuntQueue();
      else if (huntStage.value === "transfers") sortKey.value = defaultSortForTransfers();
    } else if (next === "needs-you") sortKey.value = defaultSortForNeedsYou(needsYouLane.value);
  }
  writeUrl();
  // The view reads; the shell reads what the rail shows. refreshAll would read the list a second time on top of
  // startPageLoad, and bump refreshToken for views that have just mounted and are already fetching.
  if (!keepList) startPageLoad();
  if (next !== "settings") void refreshShell();
};

// Every view has its own URL, so a link can point at one and back and forward move between pages.
const navigateFromStatistics = (target: StatisticsNavTarget): void => {
  if (target.kind !== "library") return;
  const query: ListQuery = {
    ...EMPTY_QUERY,
    status: target.status ?? "all",
    genres: target.genres ?? [],
    page: 1,
  };
  statusFilter.value = query.status;
  genreFilter.value = query.genres;
  page.value = 1;
  view.value = "library";
  startPageLoad();
  showDiagnostics.value = false;
  clearSelection();
  window.history.pushState(null, "", statisticsNavHref(target));
  syncReleaseReviewFromLocation();
  syncDocumentTitle();
  void refreshAll();
};

const navigateFromHelp = (target: HelpNavTarget): void => {
  switch (target.kind) {
    case "library": {
      const query: ListQuery = { ...EMPTY_QUERY, status: target.status ?? "all", page: 1 };
      statusFilter.value = query.status;
      page.value = 1;
      view.value = "library";
      startPageLoad();
      showDiagnostics.value = false;
      clearSelection();
      window.history.pushState(null, "", helpNavHref(target));
      syncReleaseReviewFromLocation();
      syncDocumentTitle();
      void refreshAll();
      return;
    }
    case "wantlist": {
      statusFilter.value = target.status ?? "all";
      page.value = 1;
      showDiagnostics.value = false;
      clearSelection();
      window.history.pushState(null, "", helpNavHref(target));
      activate("wantlist");
      syncReleaseReviewFromLocation();
      syncDocumentTitle();
      void refreshAll();
      return;
    }
    case "hunt":
      showHuntStage(target.stage);
      return;
    case "needs-you":
      showNeedsYouDefault();
      return;
    case "handling":
      showView("handling");
      return;
    case "search":
      showView("search");
      return;
    case "settings":
      showView("settings");
      return;
    default: {
      const _never: never = target;
      return _never;
    }
  }
};

const showView = (next: AppView): void => {
  if (next === view.value && next !== "hunt") {
    if (reviewReleaseId.value !== null) {
      window.history.pushState(null, "", `${pathOf(next)}`);
      syncReleaseReviewFromLocation();
      syncDocumentTitle();
    }
    return;
  }
  if (next === "needs-you") {
    showNeedsYouDefault();
    return;
  }
  if (next === "hunt") {
    showHuntStage("queue");
    return;
  }
  window.history.pushState(null, "", `${pathOf(next)}`);
  activate(next);
};

const openSettingsDiagnostics = (): void => {
  const path = pathOf("diagnostics");
  if (normalizePath(window.location.pathname) !== path) {
    window.history.pushState(null, "", path);
  }
  activate("diagnostics");
  syncDocumentTitle();
};

const closeSettingsDiagnostics = (): void => {
  showDiagnostics.value = false;
  if (view.value === "settings") window.history.replaceState(null, "", pathOf("settings"));
};

const paletteCommands = computed<CommandItem[]>(() => [
  { id: "library", label: "Library", icon: "library", shortcut: "⌘1", keywords: "collection home", run: () => showView("library") },
  { id: "hunt", label: "Hunt", icon: "download", shortcut: "⌘2", keywords: "queue transfers", run: () => showHuntStage("queue") },
  {
    id: "needs",
    label: "Needs you",
    icon: "alert",
    shortcut: "⌘3",
    keywords: "failed inbox",
    run: () => showNeedsYouDefault(),
  },
  ...NEEDS_YOU_LANES.map((lane) => ({
    id: `needs-${lane.lane}`,
    label: `Needs you · ${lane.label}`,
    icon: lane.icon,
    keywords: `inbox ${lane.label}`,
    run: () => showNeedsYouLane(lane.lane),
  })),
  { id: "handling", label: "Handling", icon: "refresh", shortcut: "⌘4", keywords: "auto retry", run: () => showView("handling") },
  { id: "search", label: "Manual search", icon: "search", shortcut: "⌘5", keywords: "search soulseek", run: () => showView("search") },
  { id: "stats", label: "Statistics", icon: "chart", keywords: "metrics genre", run: () => showView("stats") },
  { id: "settings", label: "Settings", icon: "sliders", shortcut: "⌘,", keywords: "preferences", run: () => showView("settings") },
  {
    id: "hunt-queue",
    label: "Hunt · Queue",
    icon: "clock",
    keywords: "waiting searching",
    run: () => showHuntStage("queue"),
  },
  {
    id: "hunt-transfers",
    label: "Hunt · Transfers",
    icon: "download",
    keywords: "downloads active",
    run: () => showHuntStage("transfers"),
  },
  {
    id: "hunt-auto",
    label: "Hunt · Auto",
    icon: "refresh",
    keywords: "automatic unattended",
    run: () => showHuntStage("auto"),
  },
  {
    id: "find-library",
    label: "Find in library",
    icon: "search",
    keywords: "filter search collection",
    run: () => {
      void (async () => {
        showView("library");
        await nextTick();
        librarySearchRef.value?.focus();
      })();
    },
  },
  {
    id: "open-library-folder",
    label: "Open library folder",
    icon: "folder",
    keywords: "folder files explorer finder",
    run: () => void openDownloadFolder(),
  },
  {
    id: "diagnostics",
    label: "Diagnostics",
    icon: "activity",
    keywords: "monitor batches log",
    run: () => openSettingsDiagnostics(),
  },
]);

const dragEventHasFiles = (event: DragEvent): boolean => {
  const types = event.dataTransfer?.types;
  if (types === undefined) return false;
  return [...types].includes("Files");
};

const onMainDragEnter = (event: DragEvent): void => {
  if (!isLibraryView.value || !dragEventHasFiles(event)) return;
  libraryCsvDragDepth.value += 1;
};

const onMainDragLeave = (): void => {
  libraryCsvDragDepth.value = Math.max(0, libraryCsvDragDepth.value - 1);
};

const onMainCsvDrop = async (event: DragEvent): Promise<void> => {
  libraryCsvDragDepth.value = 0;
  if (!isLibraryView.value) return;
  const file = [...(event.dataTransfer?.files ?? [])].find((item) => item.name.toLowerCase().endsWith(".csv"));
  if (file === undefined) {
    toast.push("That is not a CSV file.", "error");
    return;
  }
  try {
    const summary = await uploadCollectionCsv(file);
    toast.push(`Added ${summary.recordsNew} ${summary.recordsNew === 1 ? "record" : "records"}, updated ${summary.recordsUpdated}.`, "success", 4000);
    await refreshAll();
  } catch (error) {
    toast.push(errorMessageFor(error, "Could not read that file."), "error", 4500);
  }
};

// Back, forward and a hand-edited URL land here. The history already holds the new path, so this never pushes.
const applyRoute = (): void => {
  if (isSetupPath(window.location.pathname)) {
    isSetup.value = true;
    return;
  }
  const leavingSetup = isSetup.value;
  isSetup.value = false;
  if (leavingSetup) {
    void bootstrapMainApp();
  }
  const compareId = parseReleaseCompareId(window.location.pathname);
  if (compareId !== null) {
    compareReleaseId.value = compareId;
    reviewReleaseId.value = null;
    releaseTabTitle.value = releaseTitleFromLists(compareId);
    return;
  }
  compareReleaseId.value = null;
  const missingId = parseReleaseMissingId(window.location.pathname);
  if (missingId !== null) {
    reviewReleaseId.value = missingId;
    reviewMissingTracks.value = true;
    releaseTabTitle.value = releaseTitleFromLists(missingId);
    return;
  }
  const releaseId = parseReleaseId(window.location.pathname);
  if (releaseId !== null) {
    reviewReleaseId.value = releaseId;
    reviewMissingTracks.value = false;
    releaseTabTitle.value = releaseTitleFromLists(releaseId);
    return;
  }
  reviewReleaseId.value = null;
  reviewMissingTracks.value = false;
  releaseTabTitle.value = null;
  const next = parseRoute(window.location.pathname);
  if (next === null) {
    // An unknown path is not a page. Replace it in place rather than leaving a bad entry in the history.
    window.history.replaceState(null, "", pathOf("library"));
    activate("library");
    return;
  }
  // Back and forward restore the filters as well as the page, so a filtered view is a real history entry (R17).
  showDiagnostics.value = diagnosticsFromPath(window.location.pathname);
  const routeSearch = window.location.search;
  const { query } = parseListQuery(routeSearch);
  routeStartsItsOwnLoad = true;
  try {
    applyQuery(query);
  } finally {
    routeStartsItsOwnLoad = false;
  }
  if (next === "hunt") {
    const legacyStage = new URLSearchParams(routeSearch).get("stage") === "transfers" ? "transfers" : null;
    huntStage.value =
      parseHuntStage(window.location.pathname) ?? legacyStage ?? huntStageForPath(window.location.pathname);
    const huntPath = pathOfHuntStage(huntStage.value);
    const pathNow = normalizePath(window.location.pathname);
    if (pathNow !== huntPath || legacyStage !== null) {
      const params = new URLSearchParams(routeSearch);
      params.delete("stage");
      const qs = params.toString();
      window.history.replaceState(null, "", `${huntPath}${qs === "" ? "" : `?${qs}`}`);
    }
  }
  if (next === "needs-you") {
    const laneFromPath = parseNeedsYouLane(window.location.pathname);
    needsYouLane.value = laneFromPath ?? defaultNeedsYouLane(inboxCounts.value);
    if (laneFromPath === null) {
      window.history.replaceState(null, "", pathOfNeedsYouLane(needsYouLane.value));
    }
  }
  // Transfers only lists the active stages; a status the page cannot show falls back to its default tab.
  if (next === "hunt" && huntStage.value === "transfers" && !TRANSFER_FILTER_STATUSES.has(statusFilter.value)) {
    statusFilter.value = "all";
  }
  // No ?sort= means the lane/stage picks the default (Collection keeps artist).
  if (!new URLSearchParams(routeSearch).has("sort")) {
    if (next === "needs-you") sortKey.value = defaultSortForNeedsYou(needsYouLane.value);
    else if (next === "hunt") {
      if (huntStage.value === "queue") sortKey.value = defaultSortForHuntQueue();
      else if (huntStage.value === "transfers") sortKey.value = defaultSortForTransfers();
    }
  }
  activate(next, true);
  syncCanonicalPath();
};

// Writes a parsed URL state into the refs. Does not touch the address bar.
// Set by applyRoute around its applyQuery call, the one caller that activates a view straight after.
let routeStartsItsOwnLoad = false;
const applyQuery = (query: ListQuery): void => {
  searchText.value = query.q;
  letterFilter.value = query.letter;
  decadeFilter.value = query.decades;
  genreFilter.value = query.genres;
  styleFilter.value = query.styles;
  statusFilter.value = query.status;
  coverageFilter.value = query.coverage;
  sortKey.value = query.sort;
  page.value = query.page;
  // applyRoute activates the view itself, which starts the load: a second one here would race for the list.
  if (!routeStartsItsOwnLoad) startPageLoad();
};

useEventListener(window, "popstate", applyRoute);

// Settings can change the page size. The watch above reloads the list from the first page.
const applyPageSize = (next: SettingsResponse): void => {
  pageSize.value = next.pageSize;
};

// Live updates: the server says what changed, and the page re-reads what it shows. Bursts are coalesced,
// and a change that arrives during a reload triggers one more reload, so nothing is left stale.
let liveRefreshing = false;
let liveAgain = false;
// Reads only what the page on screen can show. Opening a release puts its panel over the list, so a live refresh
// behind it (or the background re-read every few seconds) has no row to update: the panel reloads on `changed`.
const viewReadsList = (): boolean =>
  view.value !== "settings" &&
  !isSearchView.value &&
  !isHandlingView.value &&
  view.value !== "stats" &&
  view.value !== "help" &&
  (reviewReleaseId.value === null || compareReleaseId.value !== null) &&
  compareReleaseId.value === null;

// The background re-read the live socket drives. It asks for the list only when a list is on screen.
const refreshLive = async (): Promise<void> => {
  if (liveRefreshing) {
    liveAgain = true;
    return;
  }
  liveRefreshing = true;
  try {
    do {
      liveAgain = false;
      const previousCounts = JSON.stringify(counts.value);
      await Promise.all([
        viewReadsList() ? load({ background: true }) : Promise.resolve(),
        isHuntQueue.value || isLibraryView.value || isNeedsYouView.value ? loadWaiting() : Promise.resolve(),
        loadActiveDownloads(),
        loadAutoHuntStatus(),
        loadVolumePaths(),
      ]);
      // A status change can move a release into or out of another view, so the Failed view reloads too.
      if (JSON.stringify(counts.value) !== previousCounts) refreshToken.value += 1;
    } while (liveAgain);
  } finally {
    liveRefreshing = false;
  }
};

const refreshQueueSoon = useDebounceFn(refreshQueue, 150, { maxWait: 500 });
const refreshLiveSoon = useDebounceFn(refreshLive, 150, { maxWait: 500 });
const refreshOnChange = (): void => {
  void refreshQueueSoon();
  void refreshLiveSoon();
};

const live = useLive();
provide(liveKey, live);
live.subscribe({
  kinds: ["release", "batch", "bulk_job", "collection", "paths", "activity"],
  onChange: (change) => {
    // A volume going away is operational state, not a data change: the banner has to appear for a tab sitting on any
    // view, and the shell must not stat the volume itself to find out.
    if (change.kind === "paths") {
      volumePathsNotice.value = change.reachable ? null : (change.message ?? "A library or download folder could not be read.");
      volumePathsLastCheckAt.value = Date.now();
      return;
    }
    if (change.kind === "activity") {
      void surfaceActivity(change.activityId);
      return;
    }
    refreshOnChange();
  },
  onResync: refreshOnChange,
});

// A hidden tab may have missed events while it was throttled. Catch up once when it is shown again.
const visibility = useDocumentVisibility();
watch(visibility, (state) => {
  if (state === "visible") refreshOnChange();
});

const clearTransientNotices = (): void => {
  if (batchNotice.value !== null && TRANSIENT_NOTICE.test(batchNotice.value)) batchNotice.value = null;
  if (errorMessage.value !== null && TRANSIENT_NOTICE.test(errorMessage.value)) errorMessage.value = null;
  if (activeDownloadsError.value !== null && TRANSIENT_NOTICE.test(activeDownloadsError.value)) {
    activeDownloadsError.value = null;
  }
};

const recoverAfterOutage = async (): Promise<void> => {
  try {
    await fetchHealth();
  } catch {
    return;
  }
  clearTransientNotices();
  await refreshAll();
};

// A dead live socket stops refreshLive, so a one-shot fetch failure can leave a red banner until restart.
useIntervalFn(
  () => {
    if (errorMessage.value === null && activeDownloadsError.value === null) return;
    void recoverAfterOutage();
  },
  20_000,
);

watch(
  () => live.status.value,
  (status, previous) => {
    if (status !== "connected" || previous === undefined || previous === "connected") return;
    void recoverAfterOutage();
  },
);

const openDownloadFolder = async (): Promise<void> => {
  headerNotice.value = null;
  try {
    await openLibraryFolder();
  } catch (error) {
    headerNotice.value = errorMessageFor(error, "Could not open the folder.");
  }
};

const openFolderOfRelease = async (releaseId: number): Promise<void> => {
  headerNotice.value = null;
  try {
    await openReleaseFolder(releaseId);
  } catch (error) {
    headerNotice.value = errorMessageFor(error, "Could not open the folder.");
  }
};

useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (isNavOpen.value && event.key === "Escape") {
    event.preventDefault();
    isNavOpen.value = false;
    return;
  }
  if (compareReleaseId.value !== null && event.key === "Escape") {
    event.preventDefault();
    finishResolution();
    return;
  }
  if (reviewReleaseId.value !== null && event.key === "Escape") {
    event.preventDefault();
    closeReview();
    return;
  }
  const mod = event.metaKey || event.ctrlKey;
  const key = event.key;
  if (mod && key.toLowerCase() === "k" && !isSetup.value) {
    event.preventDefault();
    commandPaletteOpen.value = !commandPaletteOpen.value;
    return;
  }
  if (mod && key.toLowerCase() === "f" && view.value === "library") {
    event.preventDefault();
    void nextTick(() => librarySearchRef.value?.focus());
    return;
  }
  if (commandPaletteOpen.value) return;
  if (!mod) return;
  if (key === "1") {
    event.preventDefault();
    showView("library");
  } else if (key === "2") {
    event.preventDefault();
    showHuntStage("queue");
  } else if (key === "3") {
    event.preventDefault();
    showNeedsYouDefault();
  } else if (key === "4") {
    event.preventDefault();
    showView("handling");
  } else if (key === ",") {
    event.preventDefault();
    showView("settings");
  }
});

const bootstrapMainApp = async (): Promise<void> => {
  try {
    const config = await fetchConfig();
    discogsConfigured.value = config.discogsConfigured === true;
    // An older server may not send pageSize. Keep the default rather than sending undefined to the API.
    if (isPageSize(config.pageSize)) pageSize.value = config.pageSize;
  } catch {
    // Keep the default batch and page sizes if the config endpoint is unreachable.
  }
  // Both lists, so the Waiting badge is right on a cold load of any page, not only after visiting the Collection.
  // applyRoute restores the filters the URL carries, including the Transfers stage guard.
  applyRoute();
  await refreshAll();
  if (view.value === "needs-you" && parseNeedsYouLane(window.location.pathname) === null) {
    needsYouLane.value = defaultNeedsYouLane(inboxCounts.value);
  }
  syncCanonicalPath();
  // A search may already be running from an earlier visit. The queue is read now, and changes arrive by socket.
  await refreshQueue();
};

onMounted(async () => {
  // The wizard is a page of its own. It is reached from the server's answer, not from the nav.
  if (isSetup.value) return;
  try {
    const onboarding = await fetchOnboarding();
    // A fresh install goes straight to setup, and the URL says so, so a reload lands there too.
    if (onboarding.needsSetup) {
      isSetup.value = true;
      window.history.replaceState(null, "", setupPath());
      return;
    }
  } catch {
    // An older server has no onboarding endpoint. It is not a fresh install, so carry on.
  }
  await bootstrapMainApp();
});

// The wizard finished or was dismissed: become the app, and load what the first render skipped.
const leaveSetup = async (): Promise<void> => {
  isSetup.value = false;
  window.history.replaceState(null, "", pathOf("library"));
  await bootstrapMainApp();
};
</script>

<template>
  <SetupWizard v-if="isSetup" @done="leaveSetup" />
  <div v-else class="app">
    <div class="shell" :aria-busy="pageSwitching ? 'true' : undefined">
      <aside class="rail" aria-label="Destinations" :class="{ 'nav-open': isNavOpen }">
        <div class="rail-brand-wrap">
          <AppBrand />
        </div>
        <button
          type="button"
          class="rail-toggle"
          :aria-expanded="isNavOpen"
          aria-controls="rail-nav"
          aria-label="Menu"
          @click="isNavOpen = !isNavOpen"
        >
          <AppIcon :name="isNavOpen ? 'x' : 'menu'" />
        </button>
        <nav id="rail-nav" class="rail-nav" aria-label="Destinations" @click="isNavOpen = false">
          <RailMenuBranch
            icon="library"
            label="Library"
            :active="railBranchActive('library')"
          >
            <!-- Each destination carries its own count, so "Collection" and "Wantlist" read as two lists rather
                 than one group total that happens to sit next to whichever is first. -->
            <a
              :href="pathOf('library')"
              :aria-current="view === 'library' ? 'page' : undefined"
              @click.prevent="showView('library')"
            >
              <span class="rail-label">Collection</span>
              <span v-if="collectionTotal > 0" class="count">{{ collectionTotal.toLocaleString() }}</span>
            </a>
            <!-- The wantlist is its own page with its own URL, not a filter on Collection: the same list in a
                 different scope, so back and forward and bookmarks treat it as one destination. -->
            <a
              :href="pathOf('wantlist')"
              :aria-current="view === 'wantlist' ? 'page' : undefined"
              @click.prevent="showView('wantlist')"
            >
              <span class="rail-label">Wantlist</span>
              <span v-if="wantlistTotal > 0" class="count">{{ wantlistTotal.toLocaleString() }}</span>
            </a>
          </RailMenuBranch>

          <RailMenuBranch
            icon="download"
            label="Hunt"
            :count="huntCount"
            :active="railBranchActive('hunt')"
          >
            <a
              :href="pathOfHuntStage('queue')"
              :aria-current="isHuntQueue ? 'page' : undefined"
              @click.prevent="showHuntStage('queue')"
            >
              <span class="rail-label">Search queue</span>
              <span v-if="waitingTotal > 0" class="count">{{ waitingTotal.toLocaleString() }}</span>
            </a>
            <a
              :href="pathOfHuntStage('transfers')"
              :aria-current="isHuntTransfers ? 'page' : undefined"
              @click.prevent="showHuntStage('transfers')"
            >
              <span class="rail-label">Transfers</span>
              <span v-if="activeDownloadsTotal > 0" class="count">{{ activeDownloadsTotal.toLocaleString() }}</span>
            </a>
            <a
              :href="pathOfHuntStage('auto')"
              :aria-current="isHuntAuto ? 'page' : undefined"
              @click.prevent="showHuntStage('auto')"
            >
              <span class="rail-label">Auto</span>
              <span v-if="autoHuntPhase === 'running'" class="count auto-on live">On</span>
              <span v-else-if="autoHuntPhase === 'done'" class="count auto-on">Done</span>
              <span v-else-if="autoHuntPhase === 'paused'" class="count">Paused</span>
            </a>
          </RailMenuBranch>

          <RailMenuBranch
            icon="alert"
            label="Needs you"
            :count="needsYouCount"
            :active="railBranchActive('needsYou')"
          >
            <a
              v-for="lane in NEEDS_YOU_LANES"
              :key="lane.lane"
              :href="pathOfNeedsYouLane(lane.lane)"
              :aria-current="view === 'needs-you' && needsYouLane === lane.lane ? 'page' : undefined"
              @click.prevent="showNeedsYouLane(lane.lane)"
            >
              <span class="rail-label">{{ lane.label }}</span>
              <span
                v-if="railCountForNeedsYouLane(inboxCounts, lane.lane) > 0"
                class="count"
                :class="{
                  live: view === 'needs-you' && needsYouLane === lane.lane,
                  soft: lane.lane === 'incomplete_album' && inboxCounts.incomplete_album === 0 && inboxCounts.incomplete_album_addable > 0,
                }"
              >{{ railCountForNeedsYouLane(inboxCounts, lane.lane).toLocaleString() }}</span>
            </a>
          </RailMenuBranch>

          <a
            class="rail-dest"
            :href="pathOf('handling')"
            :aria-current="view === 'handling' ? 'page' : undefined"
            @click.prevent="showView('handling')"
          >
            <span class="rail-leading" aria-hidden="true">
              <AppIcon name="refresh" class="rail-icon" />
            </span>
            <span class="rail-label">Auto-retrying</span>
            <span v-if="handlingCount > 0" class="count">{{ handlingCount.toLocaleString() }}</span>
          </a>
          <a
            class="rail-dest"
            :href="pathOf('search')"
            :aria-current="view === 'search' ? 'page' : undefined"
            @click.prevent="showView('search')"
          >
            <span class="rail-leading" aria-hidden="true">
              <AppIcon name="search" class="rail-icon" />
            </span>
            <span class="rail-label">Soulseek lookup</span>
          </a>

          <!-- Inside the nav so the narrow sheet carries it too; `margin-top: auto` pins it to the rail's foot. -->
          <div class="rail-foot">
            <button type="button" title="Open library folder" @click="openDownloadFolder">
              <AppIcon name="folder" />
              Open library folder
            </button>
            <a
              href="/stats"
              :aria-current="view === 'stats' ? 'page' : undefined"
              @click.prevent="showView('stats')"
            >
              <AppIcon name="chart" />
              Statistics
            </a>
            <a
              href="/help"
              :aria-current="view === 'help' ? 'page' : undefined"
              @click.prevent="showView('help')"
            >
              <AppIcon name="help" />
              Help
            </a>
            <a
              href="/settings"
              :aria-current="view === 'settings' ? 'page' : undefined"
              @click.prevent="showView('settings')"
            >
              <AppIcon name="sliders" />
              Settings
            </a>
          </div>
        </nav>
      </aside>
      <div
        class="main-column"
        :class="{ 'has-bottom-dock': showBottomDock }"
        :style="mainColumnStyle"
      >
      <!-- A page switch starts at the top: the old scroll offset would otherwise land half-way down the new page. -->
      <Transition name="page-switch">
        <div v-if="pageSwitching" class="page-switch-mode" role="status" aria-label="Loading page">
          <div class="page-switch-shell">
            <span class="page-switch-bar"><span class="page-switch-bar-fill" /></span>
            <PageSkeleton />
          </div>
        </div>
      </Transition>
      <div
        ref="mainScroll"
        class="main"
        :class="{
          'library-drop-active': isLibraryCsvDrag,
          'is-release-review': reviewReleaseId !== null || compareReleaseId !== null,
        }"
        @dragenter="onMainDragEnter"
        @dragleave="onMainDragLeave"
        @dragover.prevent
        @drop.prevent="onMainCsvDrop"
      >
    <p v-if="volumePathsNotice" class="header-notice error" role="alert">{{ volumePathsNotice }}</p>
    <p v-if="headerNotice" class="header-notice error" role="alert">{{ headerNotice }}</p>

    <ResolutionModal
      v-if="compareReleaseId !== null"
      :release-id="compareReleaseId"
      :can-fetch-tracklist="discogsConfigured"
      @close="finishResolution"
      @queued="onResolutionQueued"
      @all="showAllCandidates"
    />
    <MissingTracksWorkspace
      v-else-if="reviewReleaseId !== null && reviewMissingTracks"
      :release-id="reviewReleaseId"
      @close="closeReview"
      @changed="refreshAll()"
      @titled="releaseTabTitle = $event"
    />
    <ReleasePanel
      v-else-if="reviewReleaseId !== null"
      :release-id="reviewReleaseId"
      :can-fetch-tracklist="discogsConfigured"
      full-page
      @close="closeReview"
      @changed="refreshAll()"
      @titled="releaseTabTitle = $event"
      @resolve="openResolution(reviewReleaseId!)"
    />
    <template v-else>
    <header
      class="page-header"
      :class="{
        'library-header': isLibraryView,
        'hunt-header': isHuntView,
        'has-summary': headerPageSummary.length > 0,
      }"
    >
      <div class="page-header-top">
        <div class="page-title">
          <h1>{{ viewTitle }}</h1>
          <p
            v-if="gapScoutHeaderBadge"
            class="hunt-batch pill page-title-badge"
            :class="`tone-${gapScoutHeaderBadge.tone}`"
            role="status"
            :title="gapScoutHeaderBadge.title"
          >
            <AppIcon name="search" />
            {{ gapScoutHeaderBadge.text }}
          </p>
          <button
            type="button"
            class="shell-command-compact"
            aria-label="Search or run a command"
            @click="commandPaletteOpen = true"
          >
            <AppIcon name="search" />
            <span>Search</span>
          </button>
        </div>
        <button
          type="button"
          class="shell-search"
          aria-label="Search or run a command"
          @click="commandPaletteOpen = true"
        >
          <AppIcon name="search" />
          <span>Search or run a command…</span>
          <span class="kbd">⌘K</span>
        </button>
        <p v-if="huntBatchLabel" class="hunt-batch pill tone-active" role="status">
          <AppIcon name="search" />
          {{ huntBatchLabel }}
        </p>
      </div>
      <div v-if="headerPageSummary.length > 0" class="page-summary-wrap">
        <PageSummaryStrip :items="headerPageSummary" @activate="onPageSummaryActivate" />
      </div>
      <LiveStatus />
    </header>

    <template v-if="view === 'settings'">
      <SettingsPanel
        :open-diagnostics="showDiagnostics"
        :diagnostics-email="DIAGNOSTICS_EMAIL"
        @saved="applyPageSize"
        @open-diagnostics="openSettingsDiagnostics"
        @close-diagnostics="closeSettingsDiagnostics"
      />
    </template>

    <HelpView v-else-if="view === 'help'" @navigate="navigateFromHelp" @diagnostics="openSettingsDiagnostics" />

    <StatisticsView v-else-if="view === 'stats'" @navigate="navigateFromStatistics" @loaded="onStatsLoaded" />

    <NeedsYouView
      v-else-if="view === 'needs-you'"
      :lane="needsYouLane"
      :counts="inboxCounts"
      :busy="isStartingBatch"
      :refresh-token="refreshToken"
      :page="page"
      :page-size="pageSize"
      :sort="sortKey"
      :sort-options="listSortOptions"
      :selected="selected"
      :notice="visibleBatchNotice"
      @sort="pickSort"
      @search="searchManually"
      @retry="retryRow"
      @review="openReview"
      @resolve="openResolution"
      @download-best-release="downloadBestRelease"
      @search-again="searchAgainAction"
      @retry-all="retryReleasesAction"
      @retry-inbox-lane="retryInboxLaneAction"
      @hunt-lane="huntLaneAction"
      @toggle="toggleSelect"
      @select-all="selectAll"
      @loaded="adoptInboxItems"
      @settled="onNeedsYouSettled"
      @inbox-refresh="loadInboxCounts"
      @open-settings="showView('settings')"
    />
    <nav
      v-if="view === 'needs-you' && inboxLaneTotalPages > 1"
      class="footer"
      aria-label="Pages"
    >
      <button type="button" :disabled="pageLoading || page <= 1" @click="goToPage(page - 1)">
        <AppIcon name="chevron-left" />
        Previous
      </button>
      <span class="muted">Page {{ page }} of {{ inboxLaneTotalPages }}</span>
      <button type="button" :disabled="pageLoading || page >= inboxLaneTotalPages" @click="goToPage(page + 1)">
        Next
        <AppIcon name="chevron-right" />
      </button>
    </nav>

    <HandlingView
      v-else-if="view === 'handling'"
      :refresh-token="refreshToken"
      :notice="visibleBatchNotice"
      @loaded="onHandlingLoaded"
      @retry="retryRow"
      @review="openReview"
      @resolve="openResolution"
    />

    <ManualSearchView
      v-else-if="view === 'search'"
      :queue-label="queueLabel"
      @review="openReview"
      @started="manualSearchStarted"
    />

    <template v-else-if="view === 'hunt' && huntStage === 'transfers'">
      <div class="filter-toolbar hunt-filters">
        <span class="filter-label" id="download-filter-label">Stage</span>
        <nav class="status-seg" aria-labelledby="download-filter-label">
          <button
            v-for="tab in DOWNLOAD_TABS"
            :key="tab.value"
            type="button"
            :aria-pressed="statusFilter === tab.value"
            @click="pickStatus(tab.value)"
          >
            <span class="tab-icon" :class="`tone-${tab.tone}`" aria-hidden="true">
              <AppIcon :name="tab.icon" />
            </span>
            {{ tab.label }} <span class="count">{{ downloadTabCount(tab.value) }}</span>
          </button>
        </nav>
        <SortSelect :sort="sortKey" :options="listSortOptions" @pick="pickSort" />
      </div>
      <p v-if="activeDownloadsError" class="error" role="alert">{{ activeDownloadsError }}</p>
      <p v-if="visibleBatchNotice" class="notice" role="status">{{ visibleBatchNotice }}</p>
      <ListActionBar v-if="transferItems.length > 0">
        <button
          v-if="failedTransferIds.length > 0"
          type="button"
          class="compact"
          @click="retryReleasesAction(failedTransferIds)"
        >
          <AppIcon name="refresh" />
          Retry all ({{ failedTransferIds.length }})
        </button>
      </ListActionBar>
      <ul
        v-if="transferItems.length > 0"
        ref="transferList"
        class="releases virtual-list"
        :style="transferListStyle"
      >
        <ReleaseRow
          v-for="entry in transferSlice"
          :key="entry.data.releaseId"
          :style="transferRowStyle(entry.index)"
          :item="entry.data"
          :selectable="false"
          :selected="false"
          :search-busy="false"
          :compact="listCompact"
          :cancelable="entry.data.status === 'queued' || entry.data.status === 'downloading'"
          :review-on-row-click="true"
          @review="openReview(entry.data.releaseId)"
          @cancel-download="cancelTransferAction(entry.data.releaseId)"
          @retry="retryRow(entry.data.releaseId)"
          @resolve="openResolution(entry.data.releaseId)"
        />
      </ul>
      <div v-else-if="!loading" class="empty-state" role="status">
        <div class="empty-state-icon" aria-hidden="true">
          <AppIcon name="download" />
        </div>
        <p class="empty-state-title">No active transfers</p>
        <p class="empty-state-body muted">{{ emptyDownloadsMessage }}</p>
        <button
          v-if="statusFilter !== 'all'"
          type="button"
          class="compact"
          @click="pickStatus('all')"
        >
          Show active transfers
        </button>
      </div>
      <nav v-if="totalPages > 1" class="footer" aria-label="Pages">
        <button type="button" :disabled="pageLoading || page <= 1" @click="goToPage(page - 1)">
          <AppIcon name="chevron-left" />
          Previous
        </button>
        <span class="muted">Page {{ page }} of {{ totalPages }}</span>
        <button type="button" :disabled="pageLoading || page >= totalPages" @click="goToPage(page + 1)">
          Next
          <AppIcon name="chevron-right" />
        </button>
      </nav>
    </template>

    <template v-else-if="view === 'hunt' && huntStage === 'auto'">
      <AutoHuntView :refresh-token="refreshToken" @phase-change="autoHuntPhase = $event" />
    </template>

    <template v-else-if="view === 'hunt'">
      <WaitingView
        :items="waitingItems"
        :group-counts="waitingGroupCounts"
        :loaded="waitingLoaded"
        :notice="visibleBatchNotice"
        :sort="sortKey"
        :sort-options="listSortOptions"
        @sort="pickSort"
        @review="openReview"
        @remove="removeFromSearchAction"
        @download-best="downloadBest"
        @download-best-release="downloadBestRelease"
        @resolve="openResolution"
        @search-again="searchAgainAction"
      />
    </template>

    <template v-else-if="isLibraryView">
      <p v-if="isLibraryCsvDrag && !wantlistFilter" class="drop-hint" role="status">Drop a Discogs collection CSV to import</p>
      <!-- The collection's empty state is about importing; the wantlist's is about connecting Discogs, because an
           empty wantlist is not something a CSV can fill. -->
      <div v-if="isLibraryEmpty && !wantlistFilter" class="empty-state" role="status">
        <div class="empty-state-icon" aria-hidden="true">
          <AppIcon name="library" />
        </div>
        <p class="empty-state-title">No releases yet</p>
        <p class="empty-state-body muted">
          Import your Discogs collection to start hunting sources on Soulseek. You can also drop a collection CSV
          anywhere on this page.
        </p>
        <button type="button" class="primary" @click="showView('settings')">
          <AppIcon name="sliders" />
          Open Settings
        </button>
      </div>
      <div v-else-if="wantlistFilter && wantlistTotal === 0 && !loading" class="empty-state" role="status">
        <div class="empty-state-icon" aria-hidden="true">
          <AppIcon name="bookmark" />
        </div>
        <p class="empty-state-title">Your wantlist is empty</p>
        <p class="empty-state-body muted">
          Records you want on Discogs are synced here, with your collection. Add some there, then run a Discogs sync
          from Settings.
        </p>
        <button type="button" class="primary" @click="showView('settings')">
          <AppIcon name="sliders" />
          Open Settings
        </button>
      </div>
      <template v-else>
      <div class="library-toolbar">
        <label class="search-field">
          <AppIcon name="search" />
          <input
            ref="librarySearchRef"
            v-model="searchText"
            type="search"
            placeholder="Artist, title, label, catalog number"
            aria-label="Search releases"
          />
        </label>
        <nav class="status-seg" aria-label="Status">
          <button
            v-for="tab in statusTabs"
            :key="tab.value"
            type="button"
            :aria-pressed="coverageFilter === undefined && statusFilter === tab.value"
            @click="pickStatus(tab.value)"
          >
            {{ tab.label }} <span class="count">{{ scopeCountFor(tab.value).toLocaleString() }}</span>
          </button>
          <!-- The way back to a gap the user scrolled past. Only shown when there is one, so it is never a tab
               that leads nowhere; it narrows the In library list rather than opening a lane. Collection only:
               coverage describes records on disk, which is not what a wantlist is about. -->
          <button
            v-if="!wantlistFilter && (shortAlbumCount ?? 0) > 0"
            type="button"
            class="status-seg-extra"
            :aria-pressed="coverageFilter === 'short'"
            @click="pickShortAlbums"
          >
            Short albums <span class="count">{{ (shortAlbumCount ?? 0).toLocaleString() }}</span>
          </button>
        </nav>
        <SortSelect :sort="sortKey" :options="listSortOptions" @pick="pickSort" />
      </div>

      <div v-if="isFacetsOpen || hasActiveFacet" class="facets-panel">
        <div class="facet-row">
          <span id="filter-decade" class="facet-eyebrow">Decade</span>
          <nav class="chips" aria-labelledby="filter-decade">
            <button
              v-for="option in visibleDecades"
              :key="String(option.value)"
              type="button"
              :class="{ active: option.active }"
              :aria-pressed="option.active"
              @click="toggleDecade(option.value)"
            >
              {{ option.label }} <span class="count">{{ option.count }}</span>
            </button>
          </nav>
        </div>
        <div v-if="visibleGenres.length > 0" class="facet-row">
          <span id="filter-genre" class="facet-eyebrow">Genre</span>
          <nav class="chips" aria-labelledby="filter-genre">
            <button
              v-for="option in visibleGenres"
              :key="option.value"
              type="button"
              :class="{ active: option.active }"
              :aria-pressed="option.active"
              @click="toggleTag('genre', option.value)"
            >
              {{ option.value }} <span class="count">{{ option.count }}</span>
            </button>
          </nav>
        </div>
        <div v-if="visibleStyles.length > 0" class="facet-row">
          <span id="filter-style" class="facet-eyebrow">Style</span>
          <nav class="chips" aria-labelledby="filter-style">
            <button
              v-for="option in visibleStyles"
              :key="option.value"
              type="button"
              :class="{ active: option.active }"
              :aria-pressed="option.active"
              @click="toggleTag('style', option.value)"
            >
              {{ option.value }} <span class="count">{{ option.count }}</span>
            </button>
          </nav>
        </div>
        <div class="facet-row">
          <span id="filter-letter" class="facet-eyebrow">Artist index</span>
          <nav class="chips letters" aria-labelledby="filter-letter">
            <button
              type="button"
              :class="{ active: letterFilter === 'all' }"
              :aria-pressed="letterFilter === 'all'"
              @click="pickLetter('all')"
            >
              All
            </button>
            <button
              v-for="letter in LETTER_OPTIONS"
              :key="letter"
              type="button"
              :class="{ active: letterFilter === letter }"
              :aria-pressed="letterFilter === letter"
              @click="pickLetter(letter)"
            >
              {{ letter }}
            </button>
          </nav>
        </div>
        <div class="facet-foot">
          <span class="muted">{{ filterSummary }}</span>
          <button v-if="hasActiveFacet" type="button" class="compact" @click="clearAllFilters">
            Clear filters
          </button>
          <span class="grow"></span>
          <button type="button" class="compact" @click="isFacetsOpen = false">
            Hide filters
          </button>
        </div>
      </div>
      <div v-if="!isFacetsOpen && !hasActiveFacet" class="facet-foot library-toolbar">
        <span class="muted">{{ total.toLocaleString() }} matching</span>
        <span class="grow"></span>
        <button type="button" class="compact" @click="isFacetsOpen = true">
          <AppIcon name="sliders" />
          Show filters
        </button>
      </div>

      <p v-if="errorMessage" class="error" role="alert">{{ errorMessage }}</p>
      <p v-if="visibleBatchNotice" class="notice" role="status">{{ visibleBatchNotice }}</p>

      <div v-if="pageSummary.length > 0 || items.length > 0 || total > 0" class="library-list-head">
        <PageSummaryStrip v-if="pageSummary.length > 0" :items="pageSummary" />
        <ListActionBar v-if="items.length > 0 || total > 0" :density="items.length > 0">
        <button
          type="button"
          class="primary compact"
          :disabled="isStartingBatch || total === 0"
          @click="confirmHuntAll"
        >
          <AppIcon name="search" />
          Hunt all matching · {{ total.toLocaleString() }}
        </button>
      </ListActionBar>
      </div>

      <ul
        v-if="items.length > 0"
        ref="collectionList"
        class="releases virtual-list"
        :style="collectionListStyle"
      >
        <ReleaseRow
          v-for="entry in collectionSlice"
          :key="entry.data.releaseId"
          :style="collectionRowStyle(entry.index)"
          :item="entry.data"
          selectable
          :selected="selected.has(entry.data.releaseId)"
          :search-busy="isStartingBatch"
          :compact="listCompact"
          :show-wanted-marker="!wantlistFilter"
          :review-on-row-click="true"
          @toggle="toggleSelect(entry.data.releaseId)"
          @search="searchRow(entry.data.releaseId)"
          @manual-search="(query) => searchManually(entry.data.releaseId, query)"
          @review="openReview(entry.data.releaseId)"
          @open-folder="openFolderOfRelease(entry.data.releaseId)"
          @retry="retryRow(entry.data.releaseId)"
        />
      </ul>

      <!-- The collection is not empty here (that is the empty state above), so an empty page is always a filter
           that matched nothing. -->
      <div v-if="hasLoadedOnce && !loading && items.length === 0" class="empty-state" role="status">
        <div class="empty-state-icon" aria-hidden="true">
          <AppIcon name="search" />
        </div>
        <p class="empty-state-title">No matches</p>
        <p class="empty-state-body muted">Nothing in your collection matches. Try a shorter search or fewer filters.</p>
        <button v-if="hasActiveFacet || searchText !== ''" type="button" class="compact" @click="clearSearchAndFilters">
          Show everything
        </button>
      </div>

      <nav v-if="totalPages > 1" class="footer" aria-label="Pages">
        <button type="button" :disabled="pageLoading || page <= 1" @click="goToPage(page - 1)">
          <AppIcon name="chevron-left" />
          Previous
        </button>
        <span class="muted">Page {{ page }} of {{ totalPages }}</span>
        <button type="button" :disabled="pageLoading || page >= totalPages" @click="goToPage(page + 1)">
          Next
          <AppIcon name="chevron-right" />
        </button>
      </nav>
      </template>
    </template>

    </template>

      </div>
      <BottomDock
        v-if="showBottomDock"
        :activity-visible="showActivityFooter"
        :downloads="activeDownloads"
        :selection-count="selectedCount"
        :selection-label="selectionLabel"
        :queue-label="queueLabel"
        :bulk="bulkWork.bulk"
        :queue-progress-percent="queueProgressPercent"
        :show-queue-progress="showQueueProgress"
        :primary-label="searchSelectedLabel"
        :primary-icon="bulkSelectionIcon"
        :primary-disabled="bulkPrimaryDisabled"
        :show-primary="selectedCount > 0"
        :show-cancel-bulk="showCancelBulk"
        @clear="clearSelection"
        @primary="runSelected"
        @cancel-bulk="cancelActiveBulkJob"
        @open-transfers="showHuntStage('transfers')"
        @layout="onBottomDockLayout"
      />
      </div>
    </div>
    <ToastHost />
    <CommandPalette v-model:open="commandPaletteOpen" :commands="paletteCommands" />
  </div>
</template>

<style scoped>
.page-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.page-title h1 {
  flex: 1;
  min-width: 0;
}
.page-title-badge {
  flex-shrink: 0;
  max-width: min(42vw, 20rem);
}
.page-header h1 {
  margin: 0;
}
.page-summary-wrap {
  width: 100%;
}
.page-aside {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex-shrink: 0;
  text-align: right;
}
.page-meta {
  margin: 0;
  font-size: 12px;
  line-height: 1.35;
}
/* Muted secondary text lives in styles.css: one global rule, because every view uses it. */
/* Search and sort sit under the filter card, in one row, ending where the list ends. */
.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}
.facets-toggle {
  flex-shrink: 0;
  margin-left: auto;
  color: var(--accent-text);
}
.library-toolbar .search-field {
  flex: 1;
}
.sort-field {
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.small {
  font-size: 12px;
  margin: 4px 0 0;
}
.footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin: 16px 0;
}
.footer button,
.selection-bar button {
  padding: 6px 12px;
}
.footer button:disabled,
.selection-bar button:disabled {
  opacity: 0.5;
  cursor: default;
}
.release-panel-enter-active {
  transition: transform var(--duration-normal) var(--ease-drawer);
}
.release-panel-leave-active {
  transition: transform var(--duration-fast) var(--ease-out);
}
.release-panel-enter-from,
.release-panel-leave-to {
  transform: translateX(100%);
}
/* Covers the page body for the beat a switch takes, so the old page's rows are never read as the new page's. */
.main-column {
  position: relative;
}
.page-switch-mode {
  position: absolute;
  inset: 0;
  z-index: 6;
  background: var(--page-bg);
  /* Same inset as .main's own padding: the bones must sit exactly where the rows they replace will land. */
  padding: 16px 20px;
  box-sizing: border-box;
  overflow: hidden;
  pointer-events: none;
}
/* Full width of the page body: the skeleton mirrors the list it stands in for, and a list spans its page. */
.page-switch-shell {
  width: 100%;
  min-width: 0;
}
/* One hairline sweep at the top: the one thing in the overlay that says "in progress" rather than "empty". */
.page-switch-bar {
  display: block;
  height: 2px;
  margin-bottom: 18px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--fg-2) 12%, transparent);
  overflow: hidden;
}
.page-switch-bar-fill {
  display: block;
  width: 30%;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  animation: page-switch-sweep 1s var(--ease-in-out) infinite;
}
@keyframes page-switch-sweep {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(340%);
  }
}
/* The transition name is not the element's class: sharing one made Vue's leave class match the element itself and
   the overlay never finished leaving, leaving a blank sheet over the page. */
.page-switch-enter-active {
  transition: opacity var(--duration-fast) var(--ease-out);
}
.page-switch-leave-active {
  transition: opacity var(--duration-press) linear;
}
.page-switch-enter-from,
.page-switch-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .page-switch-bar-fill {
    animation: none;
    width: 100%;
  }
  .page-switch-enter-active,
  .page-switch-leave-active {
    transition: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .release-panel-enter-active,
  .release-panel-leave-active {
    transition: none;
  }
}
</style>
