<script setup lang="ts">
import { computed, onMounted, provide, ref, useTemplateRef, watch } from "vue";
import { useDebounceFn, useDocumentVisibility, useEventListener } from "@vueuse/core";

import type { ReleaseStatus } from "../../src/db/schema.ts";
import type { SettingsResponse } from "../../src/app.ts";
import type { SkippedRelease } from "../../src/batches/batch-runner.ts";
import type {
  DecadeFilter,
  ListReleasesResult,
  ReleaseListItem,
  SortKey,
} from "../../src/releases/list-releases.ts";
import { DEFAULT_PAGE_SIZE, isPageSize, type PageSize } from "../../src/settings/page-size.ts";
import {
  cancelDownloads,
  fetchActiveDownloads,
  fetchConfig,
  fetchOnboarding,
  fetchReleases,
  fetchSearchQueue,
  openLibraryFolder,
  openReleaseFolder,
  queueBestCandidates,
  removeFromSearch,
  retryReleases,
  startBatch,
  startBatchByFilter,
  startReleaseSearch,
  type BatchFilter,
  type ReleasesQuery,
  type SearchQueueSummary,
  type StartBatchResponse,
} from "./api.ts";
import { STATUS_ICONS, STATUS_LABELS, STATUS_ORDER } from "./status-labels.ts";
import {
  VIEW_TITLES,
  parseRoute,
  pathOf,
  isSetupPath,
  setupPath,
  huntStageForPath,
  parseReleaseId,
  releasePath,
  type AppView,
  type HuntStage,
} from "./route.ts";
import { parseListQuery, toSearch, type ListQuery } from "./query.ts";
import type { IconName } from "./icons.ts";
import { liveKey, useLive } from "./live/use-live.ts";
import ReleasePanel from "./components/ReleasePanel.vue";
import ResolutionModal from "./components/ResolutionModal.vue";
import FailedView from "./components/FailedView.vue";
import LiveStatus from "./components/LiveStatus.vue";
import ManualSearchView from "./components/ManualSearchView.vue";
import MonitorView from "./components/MonitorView.vue";
import AppBrand from "./components/AppBrand.vue";
import AppIcon from "./components/AppIcon.vue";
import ReleaseRow from "./components/ReleaseRow.vue";
import DownloadTable from "./components/DownloadTable.vue";
import type { ActiveDownload } from "../../src/downloads/active-downloads.ts";
import SettingsPanel from "./components/SettingsPanel.vue";
import SetupWizard from "./components/SetupWizard.vue";
import WaitingView from "./components/WaitingView.vue";
import TransportBar from "./components/TransportBar.vue";
import { useVirtualWindowList } from "./use-virtual-window-list.ts";

const DENSITY_KEY = "discogs_slskd.library_density";
const libraryCompact = ref(
  typeof localStorage !== "undefined" && localStorage.getItem(DENSITY_KEY) === "compact",
);
const collectionRowHeight = computed(() => (libraryCompact.value ? 36 : 52));
const setLibraryDensity = (compact: boolean): void => {
  libraryCompact.value = compact;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(DENSITY_KEY, compact ? "compact" : "comfortable");
  }
};

// Decades present in the collection, oldest first. "unknown" covers releases without a year.
const DECADE_OPTIONS: DecadeFilter[] = [1960, 1970, 1980, 1990, 2000, 2010, 2020, "unknown"];
// First-letter filter. "#" is artists that do not start with a letter, so it comes first.
const LETTER_OPTIONS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const TRANSFER_STATUSES: ReleaseStatus[] = ["queued", "downloading"];
// The Collection lists every release. No good match stays here rather than on the Failed page: the search ran fine,
// nothing broke, and the genre and style filters are how you find better terms for it.
const COLLECTION_STATUSES: ReleaseStatus[] = [...STATUS_ORDER];
// The Waiting view: queued for search, being searched, or searched and waiting for a candidate to be picked.
const WAITING_STATUSES: ReleaseStatus[] = ["search_queued", "searching", "candidates_found"];
const WAITING_LIMIT = 500;

// The setup wizard owns its own path and is shown instead of a view, not as one of them.
const isSetup = ref(isSetupPath(window.location.pathname));

// An unknown path is not a page. Clear it before anything reads the address bar again.
const initialView = isSetup.value ? "library" : parseRoute(window.location.pathname);
if (!isSetup.value && initialView === null) window.history.replaceState(null, "", pathOf("library"));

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
const huntStage = ref<HuntStage>(huntStageForPath(window.location.pathname));
const showDiagnostics = ref(normalizePath(window.location.pathname) === "/monitor");
if (!isSetup.value) {
  const initialRelease = parseReleaseId(window.location.pathname);
  if (initialRelease !== null) reviewReleaseId.value = initialRelease;
}
const batchSize = ref(25);
const pageSize = ref<PageSize>(DEFAULT_PAGE_SIZE);
const page = ref(initialQuery.query.page);
const statusFilter = ref<ReleaseStatus | "all">(initialQuery.query.status);
const searchText = ref(initialQuery.query.q);
const decadeFilter = ref<DecadeFilter[]>(initialQuery.query.decades);
const genreFilter = ref<string[]>(initialQuery.query.genres);
const styleFilter = ref<string[]>(initialQuery.query.styles);
// "all", or one entry of LETTER_OPTIONS.
const letterFilter = ref(initialQuery.query.letter);
const sortKey = ref<SortKey>(initialQuery.query.sort);

const items = ref<ReleaseListItem[]>([]);
const total = ref(0);
const waitingItems = ref<ReleaseListItem[]>([]);
const waitingTotal = ref(0);
const counts = ref<ListReleasesResult["counts"] | null>(null);
const decadeCounts = ref<Record<string, number>>({});
const genreCounts = ref<Record<string, number>>({});
const styleCounts = ref<Record<string, number>>({});
const collectionTotal = ref(0);

const loading = ref(false);
const errorMessage = ref<string | null>(null);
// Selection has no cap. Searches run in waves of batchSize.
const selected = ref<Set<number>>(new Set());

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));
const selectedCount = computed(() => selected.value.size);

const collectionList = useTemplateRef<HTMLUListElement>("collectionList");
const {
  slice: collectionSlice,
  totalHeight: collectionListHeight,
  rowOffset: collectionRowOffset,
} = useVirtualWindowList(items, collectionList, { itemHeight: collectionRowHeight });

const virtualRowStyle = (topPx: number): Record<string, string> => ({
  position: "absolute",
  top: `${topPx}px`,
  left: "0",
  right: "0",
});

// What is searching now and what waits behind it. New searches join the queue, so buttons stay usable.
const queue = ref<SearchQueueSummary>({ running: null, queued: 0, waitingReleases: 0 });
const batchNotice = ref<string | null>(null);
const isQueueBusy = computed(() => queue.value.running !== null || queue.value.queued > 0);
// True only while a start request is in flight, so a double click cannot start two requests.
const isStartingBatch = ref(false);

// The release whose candidates panel is open.
const reviewReleaseId = ref<number | null>(null);
// The release whose candidates disagree on quality and completeness, so the resolution dialog asks instead of sending.
const resolutionReleaseId = ref<number | null>(null);
const discogsConfigured = ref(false);
const headerNotice = ref<string | null>(null);
const isHuntView = computed(() => view.value === "hunt");
const isHuntQueue = computed(() => isHuntView.value && huntStage.value === "queue");
const isHuntTransfers = computed(() => isHuntView.value && huntStage.value === "transfers");
const isLibraryView = computed(() => view.value === "library");
const isNeedsYouView = computed(() => view.value === "needs-you");
const isSearchView = computed(() => view.value === "search");

// Opening the release that is already open closes its panel.
const closeReview = (): void => {
  reviewReleaseId.value = null;
  window.history.replaceState(null, "", `${pathOf(view.value)}${window.location.search}`);
};

const openReview = (releaseId: number): void => {
  reviewReleaseId.value = releaseId;
  window.history.pushState(null, "", releasePath(releaseId));
};

// What the search queue is doing: the batch running, and how many more are waiting behind it.
const queueLabel = computed(() => {
  const running = queue.value.running;
  if (running) {
    const waiting = queue.value.queued > 0 ? ` · ${queue.value.queued} more waiting in the queue` : "";
    return `Searching ${running.completed} of ${running.total}${waiting}`;
  }
  if (queue.value.queued > 0) return "Starting the next search…";
  return "No search is running.";
});

const selectionLabel = computed(() => (isQueueBusy.value ? queueLabel.value : `${selectedCount.value} selected`));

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

const buildQuery = (): ReleasesQuery => {
  const query: ReleasesQuery = {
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
  if (isLibraryView.value) query.facets = true;
  else query.facets = false;
  return query;
};

// The current filter state, for the URL and for "search everything matching".
const currentQuery = (): ListQuery => ({
  q: searchText.value.trim(),
  letter: letterFilter.value,
  decades: decadeFilter.value,
  genres: genreFilter.value,
  styles: styleFilter.value,
  status: statusFilter.value,
  sort: sortKey.value,
  page: page.value,
});

// Replaces the address bar instead of pushing, so typing in the search box does not fill the history (R16).
// Only writes when the string actually changed, which is what keeps a keystroke from adding an entry.
const writeUrl = (): void => {
  const params = new URLSearchParams();
  if (view.value === "hunt" && huntStage.value === "transfers") params.set("stage", "transfers");
  const filterSearch = toSearch(currentQuery());
  if (filterSearch.startsWith("?")) {
    const extra = new URLSearchParams(filterSearch.slice(1));
    extra.forEach((value, key) => params.set(key, value));
  }
  const qs = params.toString();
  const next = `${pathOf(view.value)}${qs === "" ? "" : `?${qs}`}`;
  const current = `${window.location.pathname}${window.location.search}`;
  if (next !== current) window.history.replaceState(null, "", next);
};

const pickHuntStage = (stage: HuntStage): void => {
  huntStage.value = stage;
  writeUrl();
};

// Not filtered by the toolbar or decades: this is the list of releases still to act on.
const loadWaiting = async (): Promise<void> => {
  try {
    const result = await fetchReleases({ statuses: WAITING_STATUSES, limit: WAITING_LIMIT, offset: 0, facets: false });
    waitingItems.value = result.items;
    waitingTotal.value = result.total;
    counts.value = result.counts;
    collectionTotal.value = result.collectionTotal;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : "Unknown error";
  }
};

// Only the newest request may write the list, so a slow earlier page cannot overwrite a newer filter.
let latestRequest = 0;

// Loads the current page of the list.
const load = async (): Promise<void> => {
  const requestId = ++latestRequest;
  loading.value = true;
  errorMessage.value = null;
  try {
    const result = await fetchReleases(buildQuery());
    if (requestId !== latestRequest) return;
    items.value = result.items;
    total.value = result.total;
    counts.value = result.counts;
    decadeCounts.value = result.decadeCounts;
    genreCounts.value = result.genreCounts;
    styleCounts.value = result.styleCounts;
    collectionTotal.value = result.collectionTotal;
    // A status change can shrink the list past the current page. Jump to the last page instead.
    if (result.items.length === 0 && page.value > totalPages.value) {
      page.value = totalPages.value;
      await load();
    }
  } catch (error) {
    if (requestId === latestRequest) errorMessage.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    if (requestId === latestRequest) loading.value = false;
  }
};

const goToPage = (next: number): void => {
  page.value = next;
  writeUrl();
  window.scrollTo({ top: 0 });
  void load();
};

// Any change to what is listed starts again from the first page.
const resetToFirstPage = (): void => {
  page.value = 1;
  writeUrl();
  void load();
};

const debouncedReset = useDebounceFn(resetToFirstPage, 250);

watch([statusFilter, decadeFilter, genreFilter, styleFilter, letterFilter, sortKey, pageSize], resetToFirstPage);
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

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "artist", label: "Artist" },
  { value: "title", label: "Title" },
  { value: "year", label: "Year" },
  { value: "added", label: "Recently added" },
];

// The Collection's status tabs. "No match" gets its own tab because it is the group that still needs a decision:
// the search ran, nothing passed, and the terms are what to change.
const COLLECTION_TABS: { value: ReleaseStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "not_searched", label: "Not searched" },
  { value: "no_good_match", label: "No match" },
  { value: "downloaded", label: "Downloaded" },
];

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

watch(isFacetsOpen, (open) => {
  if (typeof sessionStorage === "undefined") return;
  if (open) sessionStorage.setItem(COLLECTION_FACETS_OPEN_KEY, "1");
  else sessionStorage.removeItem(COLLECTION_FACETS_OPEN_KEY);
});
// A facet row is never hidden while it holds a selection, so a filter can always be seen and cleared.
const hasActiveFacet = computed(
  () =>
    decadeFilter.value.length > 0 ||
    genreFilter.value.length > 0 ||
    styleFilter.value.length > 0 ||
    letterFilter.value !== "all",
);

const toggleSelect = (releaseId: number): void => {
  const next = new Set(selected.value);
  if (next.has(releaseId)) {
    next.delete(releaseId);
  } else {
    next.add(releaseId);
  }
  selected.value = next;
};

const selectAll = (releaseIds: number[]): void => {
  selected.value = new Set([...selected.value, ...releaseIds]);
};

const clearSelection = (): void => {
  selected.value = new Set();
};

// "All" means the whole collection now that no good match lives here too, so the badge is the total.
const countFor = (status: ReleaseStatus | "all"): number =>
  status === "all" ? collectionTotal.value : (counts.value?.[status] ?? 0);

// The active transfer set. Downloads reads this instead of the release list, because the rows need the reason and
// the peer, which the list response does not carry (R30).
const activeDownloads = ref<ActiveDownload[]>([]);
const activeDownloadsError = ref<string | null>(null);
const activeDownloadsLoading = ref(false);

const loadActiveDownloads = async (): Promise<void> => {
  activeDownloadsLoading.value = true;
  try {
    activeDownloads.value = await fetchActiveDownloads();
    activeDownloadsError.value = null;
  } catch (error) {
    activeDownloadsError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    activeDownloadsLoading.value = false;
  }
};

// Active first: the default tab, and the only one that matters while something is moving.
const DOWNLOAD_TABS: { value: ReleaseStatus | "all"; label: string }[] = [
  { value: "all", label: "Active" },
  { value: "queued", label: "Queued" },
  { value: "downloading", label: "Downloading" },
  { value: "failed", label: "Failed" },
];

// Counts come from the active set, not the collection: this page never lists a finished record.
const downloadTabCount = (value: ReleaseStatus | "all"): number =>
  value === "all"
    ? activeDownloads.value.length
    : activeDownloads.value.filter((row) => row.status === value).length;

// Filtering happens here, not on the server: the active set is bounded (it only holds unfinished work).
const visibleDownloads = computed(() =>
  statusFilter.value === "all"
    ? activeDownloads.value
    : activeDownloads.value.filter((row) => row.status === statusFilter.value),
);

const emptyDownloadsMessage = computed(() =>
  statusFilter.value === "all"
    ? "Nothing is downloading or queued. Finished releases are in the Collection, under Downloaded."
    : `Nothing is ${statusFilter.value === "queued" ? "queued" : statusFilter.value}.`,
);

// Cancelling from the table needs the release id, which the row already has.
const cancelTransferAction = (releaseId: number): Promise<void> => cancelDownloadAction(releaseId);

const downloadsTotal = computed(() => TRANSFER_STATUSES.reduce((sum, status) => sum + countFor(status), 0));
// What the Downloads page lists, which is its whole active set. The badge matches the page (R32).
const activeDownloadsTotal = computed(() => activeDownloads.value.length);
// The badge counts failures only, like the Monitor chip's "Failed". The Failed page also lists no-good-match
// releases, and its own subtitle breaks that count down, so a badge of 16 and a page of 66 rows reads correctly.
const failedCount = computed(() => countFor("failed"));
const needsYouCount = computed(() => countFor("failed") + countFor("candidates_found"));
const huntCount = computed(() => waitingTotal.value + activeDownloadsTotal.value);

type NavEntry = { view: AppView; label: string; icon: IconName; count?: number; live?: boolean };
const DESTINATIONS = computed<NavEntry[]>(() => [
  { view: "library", label: "Library", icon: "library", count: collectionTotal.value },
  { view: "hunt", label: "Hunt", icon: "download", count: huntCount.value },
  { view: "needs-you", label: "Needs you", icon: "alert", count: needsYouCount.value, live: true },
  { view: "search", label: "Search", icon: "search" },
]);

// Bumped whenever statuses may have changed, so views that keep their own list reload.
const refreshToken = ref(0);

// Reloads both lists and the counts. Used after actions that change statuses.
const refreshAll = async (): Promise<void> => {
  refreshToken.value += 1;
  await Promise.all([load(), loadWaiting(), loadActiveDownloads()]);
};
const viewTitle = computed(() => VIEW_TITLES[view.value]);
// The tab title follows the page, so several open pages are told apart.
watch(view, (next) => {
  document.title = `${VIEW_TITLES[next]} · darksoulseek`;
}, { immediate: true });
// The API page cap: the list can hold fewer rows than the total waiting count.
const waitingListCap = computed(() =>
  waitingTotal.value > waitingItems.value.length
    ? `Showing ${waitingItems.value.length} of ${waitingTotal.value} in the list`
    : null,
);

const viewSubtitle = computed(() => {
  if (view.value === "hunt" && huntStage.value === "queue") {
    return `${waitingTotal.value} queued for search, searching, or with candidates to pick from`;
  }
  if (view.value === "hunt") return `${activeDownloadsTotal.value} active transfers`;
  if (view.value === "needs-you") {
    return `${needsYouCount.value} releases waiting on a choice or a fix`;
  }
  if (view.value === "settings") {
    return "Connections, the collection, and the rules for search, quality and retries.";
  }
  if (view.value === "search") {
    return "Search Soulseek for anything: Discogs names the release, or the words are used as typed.";
  }
  return `${collectionTotal.value} releases`;
});

// Reads the queue. When the queue drains, the lists reload so the new statuses show.
const refreshQueue = async (): Promise<void> => {
  const wasBusy = isQueueBusy.value;
  try {
    queue.value = await fetchSearchQueue();
  } catch (error) {
    batchNotice.value = error instanceof Error ? error.message : "Unknown error";
    return;
  }
  if (wasBusy && !isQueueBusy.value) await refreshAll();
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
      notes.push(`${started.skipped.length} skipped (not searchable right now, for example already queued or downloaded).`);
    }
    if (started.batchesAhead > 0) {
      notes.push(`Queued behind ${started.batchesAhead} ${started.batchesAhead === 1 ? "batch" : "batches"}.`);
    }
    batchNotice.value = notes.length > 0 ? notes.join(" ") : null;
    followQueue();
    // The accepted releases now read "Queued for search", so show that without waiting for the next tick.
    await refreshAll();
    return true;
  } catch (error) {
    batchNotice.value = error instanceof Error ? error.message : "Unknown error";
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
  if (await searchReleases([...selected.value])) {
    selected.value = new Set();
  }
};

// The Failed view runs the same bulk search, but its releases are already searched once, so the label says so.
const searchSelectedLabel = computed(() => {
  if (isNeedsYouView.value) return "Retry selected";
  return isQueueBusy.value ? "Add to queue" : "Search selected";
});

const searchRow = (releaseId: number): Promise<boolean> => searchReleases([releaseId]);

// A manual search was accepted: the release may be new, so the collection counts and the queue both need a read.
const manualSearchStarted = (): void => {
  void refreshAll();
  followQueue();
};

// How many releases the current filter matches. Drives the "search all" button and its cap explanation.
const MATCH_LIMIT = 2000;
const isOverMatchLimit = computed(() => total.value > MATCH_LIMIT);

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
  if (isOverMatchLimit.value) return;
  if (await runStart(() => startBatchByFilter(batchFilter()))) clearSelection();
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
    if (result.removed.length > 0) notes.push(`${result.removed.length} back in the collection.`);
    if (result.skipped.length > 0) {
      notes.push(`${result.skipped.length} skipped, their status changed first.`);
    }
    batchNotice.value = notes.length > 0 ? notes.join(" ") : null;
  } catch (error) {
    batchNotice.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    isRemoving.value = false;
    await refreshAll();
  }
};

// The bulk actions run on the server, one release at a time. One flag stops a second click from starting another.
const isBulkRunning = ref(false);
const runBulk = async (run: () => Promise<void>): Promise<void> => {
  if (isBulkRunning.value) return;
  isBulkRunning.value = true;
  batchNotice.value = null;
  try {
    await run();
  } catch (error) {
    batchNotice.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    isBulkRunning.value = false;
    await refreshAll();
  }
};

const skippedNote = (skipped: SkippedRelease[]): string => {
  const [first] = skipped;
  return first === undefined ? "" : ` ${skipped.length} skipped. First: ${first.reason}`;
};

// The resolution dialog, for a release whose candidates disagree. Queuing a choice in it closes it.
const openResolution = (releaseId: number): void => {
  resolutionReleaseId.value = releaseId;
};

const finishResolution = (): void => {
  resolutionReleaseId.value = null;
  void refreshAll();
};

// The choice was queued: say so, then refresh the list the release left.
const onResolutionQueued = (): void => {
  batchNotice.value = "Sent the candidate you picked.";
  finishResolution();
};

// Every candidate, with per-track ticking: the panel. The dialog only compares the top three.
const showAllCandidates = (): void => {
  reviewReleaseId.value = resolutionReleaseId.value;
  finishResolution();
};

const downloadBest = (): Promise<void> =>
  runBulk(async () => {
    const result = await queueBestCandidates();
    const plural = result.queued === 1 ? "release" : "releases";
    const low =
      result.belowFloor > 0
        ? ` ${result.belowFloor} ${result.belowFloor === 1 ? "is" : "are"} below your quality floor and stayed in the list to pick by hand.`
        : "";
    // A release whose best candidate is missing tracks is left in the list, for its row's dialog.
    const ask =
      result.incomplete.length > 0
        ? ` ${result.incomplete.length} left to pick: ${result.incomplete.length === 1 ? "its best candidate is" : "their best candidates are"} missing tracks.`
        : "";
    batchNotice.value = `Sent the best candidate of ${result.queued} ${plural}.${low}${ask}${skippedNote(result.skipped)}`;
  });

const downloadBestRelease = (releaseId: number): Promise<void> =>
  runBulk(async () => {
    const result = await queueBestCandidates([releaseId]);
    const sent =
      result.queued > 0
        ? "Sent the best candidate."
              : result.belowFloor > 0
                ? "Not sent: the best candidate is below your quality floor. Pick one by hand."
                : result.incomplete.length > 0
                  ? "The best candidate is missing tracks. Pick one in the dialog."
                  : "Nothing sent.";
    batchNotice.value = `${sent}${skippedNote(result.skipped)}`;
  });

// Retries the picked releases, each by its own error. Releases that were retried leave the selection.
const retryReleasesAction = (releaseIds: number[]): Promise<void> =>
  releaseIds.length === 0
    ? Promise.resolve()
    : runBulk(async () => {
        const result = await retryReleases(releaseIds);
        const parts: string[] = [];
        if (result.redownloading > 0) {
          parts.push(`Re-queued ${result.redownloading} failed ${result.redownloading === 1 ? "download" : "downloads"}.`);
        }
        if (result.searching > 0) parts.push(`Searching again: ${result.searching}.`);
        batchNotice.value = (parts.join(" ") || "Nothing to retry.") + skippedNote(result.skipped);
        if (result.searching > 0) followQueue();
        const skippedIds = new Set(result.skipped.map((release) => release.releaseId));
        selected.value = new Set([...selected.value].filter((id) => !releaseIds.includes(id) || skippedIds.has(id)));
      });

const retryRow = (releaseId: number): Promise<void> => retryReleasesAction([releaseId]);

// The Waiting view's "Search again": below-floor releases searched from scratch, for sources that appeared since.
// It is the same bulk search the Collection uses; candidates_found is already a searchable status.
const searchAgainAction = async (releaseIds: number[]): Promise<void> => {
  await searchReleases(releaseIds);
};

// The Failed view retries its selection. Every other view searches it.
const runSelected = (): Promise<void> =>
  isNeedsYouView.value ? retryReleasesAction([...selected.value]) : searchSelected();

// Cancels the files still waiting or transferring for one release. Files already downloaded stay.
const isCancelling = ref(false);
const cancelDownloadAction = async (releaseId: number): Promise<void> => {
  if (isCancelling.value) return;
  isCancelling.value = true;
  batchNotice.value = null;
  try {
    const result = await cancelDownloads(releaseId);
    batchNotice.value = `Cancelled ${result.cancelled} ${result.cancelled === 1 ? "file" : "files"}.`;
  } catch (error) {
    batchNotice.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    isCancelling.value = false;
    await refreshAll();
  }
};

const pickStatus = (status: ReleaseStatus | "all"): void => {
  statusFilter.value = status;
};

const pickSort = (sort: SortKey): void => {
  sortKey.value = sort;
};

// Switching views resets the status tab, the selection and the page, and the address bar follows.
const activate = (next: AppView): void => {
  if (next === view.value && next !== "hunt") return;
  if (next === "hunt" && view.value !== "hunt") huntStage.value = "queue";
  view.value = next;
  showDiagnostics.value = normalizePath(window.location.pathname) === "/monitor";
  clearSelection();
  statusFilter.value = "all";
  page.value = 1;
  writeUrl();
  if (next !== "settings") void refreshAll();
};

// Every view has its own URL, so a link can point at one and back and forward move between pages.
const showView = (next: AppView): void => {
  if (next === view.value) return;
  window.history.pushState(null, "", `${pathOf(next)}`);
  activate(next);
};

// Back, forward and a hand-edited URL land here. The history already holds the new path, so this never pushes.
const applyRoute = (): void => {
  const releaseId = parseReleaseId(window.location.pathname);
  if (releaseId !== null) {
    reviewReleaseId.value = releaseId;
    return;
  }
  reviewReleaseId.value = null;
  const next = parseRoute(window.location.pathname);
  if (next === null) {
    // An unknown path is not a page. Replace it in place rather than leaving a bad entry in the history.
    window.history.replaceState(null, "", pathOf("library"));
    activate("library");
    return;
  }
  // Back and forward restore the filters as well as the page, so a filtered view is a real history entry (R17).
  huntStage.value = huntStageForPath(window.location.pathname);
  const stage = new URLSearchParams(window.location.search).get("stage");
  if (stage === "transfers") huntStage.value = "transfers";
  showDiagnostics.value = normalizePath(window.location.pathname) === "/monitor";
  const { query } = parseListQuery(window.location.search);
  applyQuery(query);
  activate(next);
};

// Writes a parsed URL state into the refs. Does not touch the address bar.
const applyQuery = (query: ListQuery): void => {
  searchText.value = query.q;
  letterFilter.value = query.letter;
  decadeFilter.value = query.decades;
  genreFilter.value = query.genres;
  styleFilter.value = query.styles;
  statusFilter.value = query.status;
  sortKey.value = query.sort;
  page.value = query.page;
  void load();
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
      await Promise.all([load(), loadWaiting(), loadActiveDownloads()]);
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
  kinds: ["release", "batch", "collection"],
  onChange: refreshOnChange,
  onResync: refreshOnChange,
});

// A hidden tab may have missed events while it was throttled. Catch up once when it is shown again.
const visibility = useDocumentVisibility();
watch(visibility, (state) => {
  if (state === "visible") refreshOnChange();
});

const openDownloadFolder = async (): Promise<void> => {
  headerNotice.value = null;
  try {
    await openLibraryFolder();
  } catch (error) {
    headerNotice.value = error instanceof Error ? error.message : "Could not open the folder.";
  }
};

const openFolderOfRelease = async (releaseId: number): Promise<void> => {
  headerNotice.value = null;
  try {
    await openReleaseFolder(releaseId);
  } catch (error) {
    headerNotice.value = error instanceof Error ? error.message : "Could not open the folder.";
  }
};

useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (reviewReleaseId.value !== null && event.key === "Escape") {
    event.preventDefault();
    closeReview();
    return;
  }
  const mod = event.metaKey || event.ctrlKey;
  if (!mod) return;
  const key = event.key;
  if (key === "1") {
    event.preventDefault();
    showView("library");
  } else if (key === "2") {
    event.preventDefault();
    showView("hunt");
  } else if (key === "3") {
    event.preventDefault();
    showView("needs-you");
  } else if (key === "4") {
    event.preventDefault();
    showView("search");
  }
});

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
  try {
    const config = await fetchConfig();
    batchSize.value = config.batchSize;
    discogsConfigured.value = config.discogsConfigured === true;
    // An older server may not send pageSize. Keep the default rather than sending undefined to the API.
    if (isPageSize(config.pageSize)) pageSize.value = config.pageSize;
  } catch {
    // Keep the default batch and page sizes if the config endpoint is unreachable.
  }
  // Both lists, so the Waiting badge is right on a cold load of any page, not only after visiting the Collection.
  await refreshAll();
  // A search may already be running from an earlier visit. The queue is read now, and changes arrive by socket.
  await refreshQueue();
});

// The wizard finished or was dismissed: become the app, and load what the first render skipped.
const leaveSetup = async (): Promise<void> => {
  isSetup.value = false;
  window.history.replaceState(null, "", pathOf("library"));
  await refreshAll();
  await refreshQueue();
};
</script>

<template>
  <SetupWizard v-if="isSetup" @done="leaveSetup" />
  <div v-else class="app">
    <div class="shell">
      <aside class="rail" aria-label="Destinations">
        <div class="rail-brand-wrap">
          <AppBrand @home="showView('library')" />
        </div>
        <nav class="rail-dest">
          <a
            v-for="entry in DESTINATIONS"
            :key="entry.view"
            :href="pathOf(entry.view)"
            :aria-current="view === entry.view ? 'page' : undefined"
            @click.prevent="showView(entry.view)"
          >
            <AppIcon :name="entry.icon" />
            {{ entry.label }}
            <span v-if="entry.count !== undefined" class="count" :class="{ live: entry.live }">{{ entry.count }}</span>
          </a>
        </nav>
        <div class="rail-foot">
          <a
            href="/settings"
            :aria-current="view === 'settings' ? 'page' : undefined"
            @click.prevent="showView('settings')"
          >
            <AppIcon name="sliders" />
            Settings
          </a>
        </div>
      </aside>
      <div class="main">
    <p v-if="headerNotice" class="error" role="alert">{{ headerNotice }}</p>

    <ReleasePanel
      v-if="reviewReleaseId !== null"
      :release-id="reviewReleaseId"
      full-page
      @close="closeReview"
      @changed="refreshAll()"
    />
    <template v-else>
    <header class="page-header">
      <div class="page-title">
        <h1>{{ viewTitle }}</h1>
        <p class="muted">
          {{ viewSubtitle }}
          <LiveStatus />
        </p>
      </div>
      <aside class="page-aside">
        <p v-if="isHuntQueue" class="page-meta muted" role="status">{{ queueLabel }}</p>
        <p v-if="isHuntQueue && waitingListCap" class="page-meta muted">{{ waitingListCap }}</p>
        <div v-if="isLibraryView" class="density" role="radiogroup" aria-label="Density">
          <button
            type="button"
            :class="{ active: !libraryCompact }"
            :aria-pressed="!libraryCompact"
            @click="setLibraryDensity(false)"
          >
            Comfortable
          </button>
          <button
            type="button"
            :class="{ active: libraryCompact }"
            :aria-pressed="libraryCompact"
            @click="setLibraryDensity(true)"
          >
            Compact
          </button>
        </div>
        <button type="button" class="folder-button" @click="openDownloadFolder">
          <AppIcon name="folder" />
          Open library folder
        </button>
      </aside>
    </header>

    <template v-if="view === 'settings'">
      <SettingsPanel :open-diagnostics="showDiagnostics" @saved="applyPageSize" />
      <MonitorView v-if="showDiagnostics" />
    </template>
    <FailedView
      v-else-if="view === 'needs-you'"
      :busy="isStartingBatch"
      :refresh-token="refreshToken"
      :selected="selected"
      :bulk-busy="isBulkRunning"
      :notice="batchNotice"
      @search="searchManually"
      @retry="retryRow"
      @review="openReview"
      @toggle="toggleSelect"
      @select-all="selectAll"
    />
    <div v-else-if="isHuntView" class="hunt-stages" role="tablist" aria-label="Hunt stage">
      <button
        type="button"
        :aria-pressed="huntStage === 'queue'"
        @click="pickHuntStage('queue')"
      >
        Search queue
        <span class="count">{{ waitingTotal }}</span>
      </button>
      <button
        type="button"
        :aria-pressed="huntStage === 'transfers'"
        @click="pickHuntStage('transfers')"
      >
        Transfers
        <span class="count">{{ activeDownloadsTotal }}</span>
      </button>
    </div>
    <WaitingView
      v-if="isHuntQueue"
      :items="waitingItems"
      :notice="batchNotice"
      :bulk-busy="isBulkRunning"
      @review="openReview"
      @remove="removeFromSearchAction"
      @download-best="downloadBest"
      @download-best-release="downloadBestRelease"
      @resolve="openResolution"
      @search-again="searchAgainAction"
    />
    <ManualSearchView
      v-else-if="isSearchView"
      :queue-label="queueLabel"
      :discogs-configured="discogsConfigured"
      @review="openReview"
      @started="manualSearchStarted"
    />

    <!-- Downloads is about work in flight. A finished record is collection state, which the Collection filters on. -->
    <template v-else-if="isHuntTransfers">
      <div class="filter-panel">
        <div class="filter-row">
          <span class="filter-label" id="download-filter-label">Status</span>
          <nav class="tabs" aria-labelledby="download-filter-label">
            <button
              v-for="tab in DOWNLOAD_TABS"
              :key="tab.value"
              type="button"
              :class="{ active: statusFilter === tab.value }"
              :aria-pressed="statusFilter === tab.value"
              @click="pickStatus(tab.value)"
            >
              {{ tab.label }} <span class="count">{{ downloadTabCount(tab.value) }}</span>
            </button>
          </nav>
        </div>
      </div>

      <p v-if="activeDownloadsError" class="error" role="alert">{{ activeDownloadsError }}</p>
      <p v-if="batchNotice" class="notice" role="status">{{ batchNotice }}</p>

      <DownloadTable
        v-if="visibleDownloads.length > 0"
        :rows="visibleDownloads"
        :busy="isCancelling || isBulkRunning"
        :selected="selected"
        @cancel="cancelTransferAction"
        @retry="retryRow"
        @review="openReview"
        @toggle="toggleSelect"
      />
      <p v-else-if="!activeDownloadsLoading" class="empty">
        {{ emptyDownloadsMessage }}
      </p>
    </template>

    <template v-else>
      <!-- One card: the search row, then one labelled row per facet. Rows appear only when they have values to show,
           so the card grows with the collection instead of stacking anonymous chip strips. -->
      <div class="filter-panel">
        <div class="filter-row">
          <span class="filter-label">Search</span>
          <div class="toolbar">
            <label class="search-field">
              <AppIcon name="search" />
              <input
                v-model="searchText"
                type="search"
                placeholder="Search artist, title, label, catalog #"
                aria-label="Search releases"
              />
            </label>
            <label v-if="isLibraryView" class="sort-field">
              <span class="muted">Sort</span>
              <select :value="sortKey" aria-label="Sort releases" @change="pickSort(($event.target as HTMLSelectElement).value as SortKey)">
                <option v-for="option in SORT_OPTIONS" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
            </label>
            <span class="muted shown-count">{{ total }} shown</span>
          </div>
        </div>

        <!-- The Collection lists by status; Failed has its own page and its own grouping. -->
        <div v-if="isLibraryView" class="filter-row">
          <span id="filter-status" class="filter-label">Status</span>
          <nav class="tabs" aria-labelledby="filter-status">
            <button
              v-for="tab in COLLECTION_TABS"
              :key="tab.value"
              type="button"
              :class="{ active: statusFilter === tab.value }"
              :aria-pressed="statusFilter === tab.value"
              @click="pickStatus(tab.value)"
            >
              {{ tab.label }} <span class="count">{{ countFor(tab.value) }}</span>
            </button>
          </nav>
          <button
            v-if="!hasActiveFacet"
            type="button"
            class="facets-toggle"
            :aria-expanded="isFacetsOpen"
            @click="isFacetsOpen = !isFacetsOpen"
          >
            <AppIcon :name="isFacetsOpen ? 'chevron-left' : 'sliders'" />
            {{ isFacetsOpen ? "Hide filters" : "More filters" }}
          </button>
        </div>

        <!-- Facets fold away: the search row is what you need on every visit, the facets are for narrowing. Rows stay
             open while they hold a selection, so an active filter can never be hidden behind a closed toggle. -->
        <template v-if="isFacetsOpen || hasActiveFacet">
          <div class="filter-row">
            <span id="filter-decade" class="filter-label">Decade</span>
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
              <button v-if="decadeFilter.length > 0" type="button" class="clear" @click="clearDecades">
                <AppIcon name="x" />
                Clear
              </button>
            </nav>
          </div>

          <!-- Only shown once there is something to filter on, which needs a Discogs pass first. -->
          <div v-if="visibleGenres.length > 0" class="filter-row">
            <span id="filter-genre" class="filter-label">Genre</span>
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
              <button v-if="genreFilter.length > 0" type="button" class="clear" @click="clearTags('genre')">
                <AppIcon name="x" />
                Clear
              </button>
            </nav>
          </div>

          <!-- Styles narrow a genre, so this row only appears once one is picked. 200 styles is not a chip row. -->
          <div v-if="visibleStyles.length > 0" class="filter-row">
            <span id="filter-style" class="filter-label">Style</span>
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
              <button v-if="styleFilter.length > 0" type="button" class="clear" @click="clearTags('style')">
                <AppIcon name="x" />
                Clear
              </button>
            </nav>
          </div>

          <div class="filter-row">
            <span id="filter-letter" class="filter-label">Artist</span>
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
        </template>
      </div>

      <div v-if="isLibraryView" class="list-head">
        <p class="hint">
          Search all queues every release this filter matches, not only the page on screen.
          <template v-if="isOverMatchLimit">
            It matches {{ total }}, over the {{ MATCH_LIMIT }} limit, so narrow the filter first.
          </template>
        </p>
        <div class="list-actions">
          <button
            type="button"
            class="primary"
            :disabled="isStartingBatch || total === 0 || isOverMatchLimit"
            @click="searchAllMatching"
          >
            <AppIcon name="search" />
            Hunt everything shown · {{ total }}
          </button>
        </div>
      </div>

      <p v-if="errorMessage" class="error" role="alert">{{ errorMessage }}</p>
      <p v-if="batchNotice" class="notice" role="status">{{ batchNotice }}</p>

      <ul
        v-if="items.length > 0"
        ref="collectionList"
        class="releases virtual-list"
        :style="{ height: `${collectionListHeight}px` }"
      >
        <ReleaseRow
          v-for="entry in collectionSlice"
          :key="entry.data.releaseId"
          :style="virtualRowStyle(collectionRowOffset(entry.index))"
          :item="entry.data"
          :selectable="isLibraryView"
          :selected="selected.has(entry.data.releaseId)"
          :search-busy="isStartingBatch"
          :compact="libraryCompact"
          @toggle="toggleSelect(entry.data.releaseId)"
          @search="searchRow(entry.data.releaseId)"
          @manual-search="(query) => searchManually(entry.data.releaseId, query)"
          @review="openReview(entry.data.releaseId)"
          @open-folder="openFolderOfRelease(entry.data.releaseId)"
          @retry="retryRow(entry.data.releaseId)"
        />
      </ul>

      <p v-if="!loading && items.length === 0" class="muted">
        {{ total === 0 ? "No releases yet. Import your collection in Settings, from Discogs or from a CSV." : "Nothing matches this filter." }}
      </p>

      <nav v-if="totalPages > 1" class="footer" aria-label="Pages">
        <button type="button" :disabled="loading || page <= 1" @click="goToPage(page - 1)">
          <AppIcon name="chevron-left" />
          Previous
        </button>
        <span class="muted">Page {{ page }} of {{ totalPages }}</span>
        <button type="button" :disabled="loading || page >= totalPages" @click="goToPage(page + 1)">
          Next
          <AppIcon name="chevron-right" />
        </button>
      </nav>

    </template>

    <ResolutionModal
      v-if="resolutionReleaseId !== null"
      :release-id="resolutionReleaseId"
      :can-fetch-tracklist="discogsConfigured"
      @close="finishResolution"
      @queued="onResolutionQueued"
      @all="showAllCandidates"
    />

    <div
      v-if="view !== 'settings' && !isHuntQueue && !isSearchView && (isLibraryView || isNeedsYouView || isQueueBusy)"
      class="selection-bar"
      :class="{ active: selectedCount > 0 || isQueueBusy }"
      role="region"
      aria-label="Selection"
    >
      <span class="selection-count">{{ selectionLabel }}</span>
      <span class="muted">searches run in waves of {{ batchSize }}</span>
      <button type="button" :disabled="selectedCount === 0 || isStartingBatch" @click="clearSelection">
        <AppIcon name="x" />
        Clear
      </button>
      <button
        type="button"
        class="primary"
        :disabled="selectedCount === 0 || isStartingBatch || isBulkRunning"
        @click="runSelected"
      >
        <AppIcon :name="isNeedsYouView ? 'refresh' : isQueueBusy ? 'plus' : 'search'" />
        {{ searchSelectedLabel }}
      </button>
    </div>
    </template>

    <TransportBar :rows="activeDownloads" @expand="showView('hunt'); pickHuntStage('transfers')" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.rail-brand-wrap :deep(.brand) {
  padding: 0;
}
.folder-button {
  flex-shrink: 0;
  padding: 6px 12px;
}
.density {
  display: inline-flex;
  gap: 4px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm, 5px);
  background: var(--panel-2);
}
.density button {
  border: 0;
  background: none;
  padding: 4px 8px;
  font-size: 12px;
  border-radius: 4px;
}
.density button.active {
  background: var(--panel);
  box-shadow: inset 0 0 0 1px var(--line-2);
  font-weight: 600;
}
.page-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin: 20px 0 4px;
}
.page-title {
  min-width: 0;
}
.page-header h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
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
  max-width: 280px;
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
.search-field {
  flex: 1;
  position: relative;
  display: flex;
  align-items: center;
  color: var(--muted);
}
.search-field svg {
  position: absolute;
  left: 10px;
  pointer-events: none;
}
.sort-field {
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.sort-field select {
  padding: 5px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font: inherit;
  font-size: 13px;
  background: var(--surface);
  color: var(--text);
}
.small {
  font-size: 12px;
  margin: 4px 0 0;
}
.toolbar input {
  flex: 1;
  padding: 6px 10px 6px 32px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 14px;
  background: var(--surface);
  color: var(--text);
}
.releases {
  list-style: none;
  padding: 0;
  margin: 0;
  border-top: 1px solid var(--border);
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
/* The bar slides up into place, so its hidden state has no height of its own. */
.selection-bar {
  transform: translateY(100%);
  transition: transform 0.15s ease;
}
.selection-bar.active {
  transform: translateY(0);
}
.release-panel-enter-active,
.release-panel-leave-active {
  transition: transform 0.18s ease;
}
.release-panel-enter-from,
.release-panel-leave-to {
  transform: translateX(100%);
}
@media (prefers-reduced-motion: reduce) {
  .release-panel-enter-active,
  .release-panel-leave-active {
    transition: none;
  }
}
</style>
