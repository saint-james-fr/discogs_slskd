<script setup lang="ts">
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";

import { isListName, rememberListQuery } from "@/app/list-memory";
import { releaseKeys } from "@/app/queries";
import { commands, type DecadeDto, errorMessage, type ReleaseRow as Row, type ScopeDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiFilterRow from "@/shared/ui/UiFilterRow.vue";
import UiListRow from "@/shared/ui/UiListRow.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSegmentedControl, { type Segment } from "@/shared/ui/UiSegmentedControl.vue";
import UiSelect, { type SelectOption } from "@/shared/ui/UiSelect.vue";
import UiSelectionBar from "@/shared/ui/UiSelectionBar.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import type { SummaryCell } from "@/shared/ui/summary-cell";

import { sortOptionsForFields } from "@/shared/release-sort";
import UiSortControl from "@/shared/ui/UiSortControl.vue";
import UiTabRow, { type TabItem } from "@/shared/ui/UiTabRow.vue";

import { readDensity, storeDensity, type Density } from "./density";
import {
  decadeParam,
  DEFAULT_FILTERS,
  isFiltered,
  type LibraryFilters,
  letterParam,
  libraryQuery,
  listRequest,
  PAGE_SIZE,
  parseLibraryQuery,
  parseSortParam,
  SORT_DEFAULTS,
  SORTS,
  sortParam,
  STATUSES,
} from "./library-url";
import { queueOptimistically, rollBackRow } from "./optimistic-download";
import { rowAction, rowState } from "./row-text";
import SearchSplit from "./SearchSplit.vue";
import TrackProgressBar from "./TrackProgressBar.vue";

const props = defineProps<{
  /** The scope this page is. Each is its own destination, never a filter on one list: `library` is the Collection. */
  fixedScope: ScopeDto;
}>();

/**
 * The library's five tracks: pick, art, record, state, action. The page owns them; the shared row only supplies the
 * grammar. `--cover-size` moves with the density, so the head and the rows cannot drift apart.
 */
const ROW_GRID =
  "grid-cols-[2rem_var(--cover-size)_minmax(0,1fr)_minmax(12.5rem,14rem)_8rem] max-shell:grid-cols-[2.75rem_2.25rem_minmax(0,1fr)_auto]";

const route = useRoute();
const router = useRouter();

const filters = computed(() => {
  const read = parseLibraryQuery(route.query);
  return { ...read, scope: props.fixedScope };
});

/** Row 4.5: a display preference, remembered on this machine rather than stored. */
const density = ref<Density>(readDensity(typeof localStorage === "undefined" ? undefined : localStorage));
const densityOptions: Segment<Density>[] = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
];
const setDensity = () => {
  storeDensity(typeof localStorage === "undefined" ? undefined : localStorage, density.value);
};

watchEffect(() => {
  if (isListName(route.name)) {
    rememberListQuery(route.name, route.query);
  }
});

const releases = useQuery({
  queryKey: computed(() => releaseKeys.list(listRequest(filters.value))),
  queryFn: ({ queryKey }) => commands.listReleases(queryKey[2]),
  placeholderData: keepPreviousData,
});

const page = computed(() => releases.data.value);

/**
 * The address, with the page's own scope left out: `collection` is what `/library` already means, and writing it
 * would put the page in every filter change and every Back.
 */
const address = (change: Partial<LibraryFilters>) =>
  libraryQuery({ ...filters.value, scope: null, ...change });

// A page past the end (releases removed, or an old link) moves to the last page that has rows.
watch(page, (current) => {
  if (current && !releases.isPlaceholderData.value && current.rows.length === 0 && filters.value.page > 1) {
    const last = Math.max(1, Math.ceil(current.total / PAGE_SIZE));
    void router.replace({ query: address({ page: last }) });
  }
});

/** Filters push a history entry so Back undoes them. Typing pushes one entry when a search starts and replaces it
 * after, so Back returns to the list before the search rather than replaying each key. */
const update = (change: Partial<LibraryFilters>, history: "push" | "replace" = "push") => {
  const query = address({ page: 1, ...change });
  void (history === "push" ? router.push({ query }) : router.replace({ query }));
};

/**
 * The field owns what is typed. Navigation is async, so binding the field to the address would put an older value
 * back into it on any re-render before the address caught up, eating keystrokes. The address only overwrites the
 * field when it changes for another reason (Back, Clear filters); the router drops superseded navigations, so the
 * address never lands on an older keystroke.
 */
const text = ref(filters.value.text);
let sentText = text.value;

watch(
  () => filters.value.text,
  (fromAddress) => {
    if (fromAddress !== sentText) {
      text.value = fromAddress;
      sentText = fromAddress;
    }
  },
);

watch(text, (value) => {
  if (value !== sentText) {
    const history = sentText === "" ? "push" : "replace";
    sentText = value;
    update({ text: value }, history);
  }
});

/** Ownership tabs: what the record is to the library, not what a background job happens to be doing. */
const libraryTabItems = computed((): TabItem[] => {
  const facets = page.value?.facets.statuses ?? [];
  const countOf = (status: (typeof STATUSES)[number]) =>
    facets.find((facet) => facet.value === status)?.count ?? 0;
  const all = facets.reduce((total, facet) => total + facet.count, 0);
  const incomplete = countOf("not_hunted") + countOf("hunting") + countOf("candidates_found");
  const tabs = [
    { key: "", label: "All", status: null, incomplete: false, count: all },
    { key: "complete", label: "Complete", status: "complete", incomplete: false, count: countOf("complete") },
    { key: "incomplete", label: "Incomplete", status: null, incomplete: true, count: incomplete },
    {
      key: "not_hunted",
      label: "Never hunted",
      status: "not_hunted",
      incomplete: false,
      count: countOf("not_hunted"),
    },
    {
      key: "nothing_wanted",
      label: "Skipped",
      status: "nothing_wanted",
      incomplete: false,
      count: countOf("nothing_wanted"),
    },
    {
      key: "no_tracks",
      label: "No tracklist",
      status: "no_tracks",
      incomplete: false,
      count: countOf("no_tracks"),
    },
  ] as const;
  const current = filters.value.incomplete ? "incomplete" : (filters.value.status ?? "");
  return tabs.map((tab) => ({
    key: tab.key,
    label: tab.label,
    to: { query: address({ status: tab.status, incomplete: tab.incomplete }) },
    count: tab.count,
    disabled: tab.count === 0 && current !== tab.key,
  }));
});

const currentTab = computed(() => (filters.value.incomplete ? "incomplete" : (filters.value.status ?? "")));

const withCurrent = <T,>(
  facets: readonly { value: T; count: number }[],
  current: T | null,
  same: (a: T, b: T) => boolean,
) =>
  current === null || facets.some((facet) => same(facet.value, current))
    ? facets
    : [...facets, { value: current, count: 0 }];

const genreOptions = computed((): SelectOption<string>[] => [
  { value: "", label: "Any genre" },
  ...withCurrent(page.value?.facets.genres ?? [], filters.value.genre, (a, b) => a === b).map((facet) => ({
    value: facet.value,
    label: `${facet.value} (${String(facet.count)})`,
  })),
]);

const genre = computed({
  get: () => filters.value.genre ?? "",
  set: (value: string) => {
    update({ genre: value || null });
  },
});

/** Style: the facet the reference app has and the dropdowns lost. Same count semantics as genre. */
const styleOptions = computed((): SelectOption<string>[] => [
  { value: "", label: "Any style" },
  ...withCurrent(page.value?.facets.styles ?? [], filters.value.style, (a, b) => a === b).map((facet) => ({
    value: facet.value,
    label: `${facet.value} (${String(facet.count)})`,
  })),
]);

const style = computed({
  get: () => filters.value.style ?? "",
  set: (value: string) => {
    update({ style: value || null });
  },
});

const decadeLabel = (decade: DecadeDto) =>
  decade.kind === "of" ? `${String(decade.start)}s` : "Unknown year";

const decadeOptions = computed((): SelectOption<string>[] => [
  { value: "", label: "Any decade" },
  ...withCurrent(
    page.value?.facets.decades ?? [],
    filters.value.decade,
    (a, b) => decadeParam(a) === decadeParam(b),
  ).map((facet) => ({
    value: decadeParam(facet.value),
    label: `${decadeLabel(facet.value)} (${String(facet.count)})`,
  })),
]);

const decade = computed({
  get: () => (filters.value.decade ? decadeParam(filters.value.decade) : ""),
  set: (value: string) => {
    update({ decade: parseLibraryQuery({ decade: value }).decade });
  },
});

const letterOptions: SelectOption<string>[] = [
  { value: "", label: "Any letter" },
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((letter) => ({ value: letter, label: letter })),
  { value: "#", label: "Other characters" },
];

const letter = computed({
  get: () => (filters.value.letter ? letterParam(filters.value.letter) : ""),
  set: (value: string) => {
    update({ letter: parseLibraryQuery({ letter: value }).letter });
  },
});

const sortOptions = sortOptionsForFields(SORTS);

/** The one order control: picking an option chooses the field and its direction together. */
const sort = computed({
  get: () => sortParam(filters.value.sort, filters.value.direction),
  set: (value: string) => {
    const choice = parseSortParam(value);
    if (choice !== null) {
      update(choice);
    }
  },
});

const range = computed(() => {
  const total = page.value?.total ?? 0;
  const from = (filters.value.page - 1) * PAGE_SIZE;
  return { from: from + 1, to: Math.min(from + PAGE_SIZE, total), total };
});

const goToPage = (number: number) => {
  void router.push({ query: address({ page: number }) });
};

const clearFilters = () => {
  void router.push({
    query: libraryQuery({
      ...DEFAULT_FILTERS,
      sort: filters.value.sort,
      direction: SORT_DEFAULTS[filters.value.sort],
    }),
  });
};

/** The one-row answer to "where am I", in the reference app's shape: what this list holds and how much of it is done. */
const summary = computed((): SummaryCell[] => {
  const current = page.value;
  if (!current) {
    return [];
  }
  const of = (status: (typeof STATUSES)[number]) =>
    current.facets.statuses.find((facet) => facet.value === status)?.count ?? 0;
  const cells: SummaryCell[] = [
    { label: "Records", value: current.total, icon: "library", tone: "accent" },
    // "In library" is the tab's word for the complete status, which a release keeps while a few tracks are still
    // missing, so the strip says what it counts instead.
    { label: "Complete", value: of("complete"), icon: "album", tone: "ok" },
    { label: "Never hunted", value: of("not_hunted"), icon: "search", tone: "warn" },
  ];
  return cells;
});

/** The same answer as the old strip, in the page header: one line, no card, no second place to look. */
const summaryLine = computed(() => {
  const cells = summary.value;
  return cells.length === 0
    ? ""
    : cells.map((cell) => `${cell.value.toLocaleString()} ${cell.label.toLowerCase()}`).join(" · ");
});

const huntSelected = useMutation({ mutationFn: (ids: number[]) => commands.huntSelected(ids) });
const huntMatching = useMutation({ mutationFn: () => commands.huntMatching(listRequest(filters.value)) });
const huntAllArmed = ref(false);
const neverHuntedCount = computed(
  () => page.value?.facets.statuses.find((facet) => facet.value === "not_hunted")?.count ?? 0,
);
const startHuntAll = () => {
  if (!huntAllArmed.value) {
    huntAllArmed.value = true;
    return;
  }
  huntAllArmed.value = false;
  huntMatching.mutate();
};

/**
 * Selection (row checkboxes) is the model the reference app has and the rebuild was missing: "hunt these 40" is the
 * app's main verb, and picking rows is how a collector says which. It is not the same as a filter — the rows stay
 * picked while the filter changes, which is the point.
 */
const selected = ref<Set<number>>(new Set());
const isSelected = (id: number) => selected.value.has(id);
const toggle = (id: number, on: boolean) => {
  const next = new Set(selected.value);
  if (on) {
    next.add(id);
  } else {
    next.delete(id);
  }
  selected.value = next;
};
/** Only the rows on screen: a "select all" that silently reached other pages would act on what the user cannot see. */
const allOnPageSelected = computed(() => {
  const rows = page.value?.rows ?? [];
  return rows.length > 0 && rows.every((release) => selected.value.has(release.id));
});
const toggleAllOnPage = (on: boolean) => {
  const next = new Set(selected.value);
  for (const release of page.value?.rows ?? []) {
    if (on) {
      next.add(release.id);
    } else {
      next.delete(release.id);
    }
  }
  selected.value = next;
};
const clearSelection = () => {
  selected.value = new Set();
};

const selectedHuntable = computed(() => {
  const rows = page.value?.rows ?? [];
  return rows.filter((release) => selected.value.has(release.id) && release.status === "not_hunted");
});

const startSelectedHunt = () => {
  huntSelected.mutate(
    selectedHuntable.value.map((release) => release.id),
    {
      onSuccess: () => {
        clearSelection();
      },
    },
  );
};

watch(filters, () => {
  huntSelected.reset();
  // A selection belongs to the list it was made in. Filters can hide the picked rows, and acting on ids the user can
  // no longer see is how a bulk action goes wrong.
  clearSelection();
});

const huntResult = computed(() => {
  const started = huntSelected.data.value;
  return started === undefined
    ? undefined
    : `Started ${String(started)} ${started === 1 ? "hunt" : "hunts"}.`;
});

/** The row's one action, sent as the command for its status. */
const client = useQueryClient();
const acting = ref<number | null>(null);
const downloadError = ref<string | null>(null);

// A refusal belongs to the list it happened on, not to the filters the user opens next.
watch(filters, () => {
  downloadError.value = null;
});

const huntOne = useMutation({ mutationFn: (id: number) => commands.huntRelease(id) });
const unskipOne = useMutation({ mutationFn: (id: number) => commands.unskipRelease(id) });
const downloadOne = useMutation({ mutationFn: (id: number) => commands.downloadBest(id) });

const act = (release: Row) => {
  switch (release.status) {
    case "not_hunted":
      acting.value = release.id;
      huntOne.mutate(release.id, { onSettled: () => (acting.value = null) });
      break;
    case "candidates_found": {
      downloadError.value = null;
      // The row turns Downloading in this frame: the command commits that same state before it answers.
      const snapshot = queueOptimistically(client, release.id);
      downloadOne.mutate(release.id, {
        onError: (error) => {
          // A refusal commits nothing: put the row back now, then refresh what else the store shows.
          rollBackRow(client, snapshot, release.id);
          void client.invalidateQueries({ queryKey: releaseKeys.lists() });
          downloadError.value = `Could not download ${release.artist} — ${release.title}: ${errorMessage(error)}`;
        },
      });
      break;
    }
    // A skipped release is not hunted; Unskip is the "let's hunt" action.
    case "nothing_wanted":
      acting.value = release.id;
      unskipOne.mutate(release.id, { onSettled: () => (acting.value = null) });
      break;
    // A row with no action is not clickable; nothing to send.
    case "hunting":
    case "complete":
    case "no_tracks":
    case "transferring":
      break;
    default: {
      const unhandled: never = release.status;
      return unhandled;
    }
  }
};

/** Hunt and Download are the row's verb; Unskip stays quiet. */
const actionVariant = (release: Row) =>
  release.status === "not_hunted" || release.status === "candidates_found" ? "primary" : "default";

const title = computed(() => {
  switch (props.fixedScope) {
    case "collection":
      return "Collection";
    case "wantlist":
      return "Wantlist";
    case "other":
      return "Other";
    default: {
      const unhandled: never = props.fixedScope;
      return unhandled;
    }
  }
});

const filtersActive = computed(() => isFiltered({ ...filters.value, scope: null }));
const libraryIsEmpty = computed(() => page.value?.total === 0 && !filtersActive.value);
const emptyTitle = computed(() => {
  switch (props.fixedScope) {
    case "collection":
      return "Your collection is empty";
    case "wantlist":
      return "Your wantlist is empty";
    case "other":
      return "Nothing in Other";
    default: {
      const unhandled: never = props.fixedScope;
      return unhandled;
    }
  }
});
const emptyBody = computed(() => {
  switch (props.fixedScope) {
    case "collection":
      return "Releases in your Discogs collection sync here. Add some there, then run a Discogs sync.";
    case "wantlist":
      return "Records you want on Discogs sync here with your collection. Add some there, then run a Discogs sync.";
    case "other":
      return "Discogs releases that are neither in your collection nor on your wantlist appear here.";
    default: {
      const unhandled: never = props.fixedScope;
      return unhandled;
    }
  }
});
</script>

<template>
  <section
    class="library grid gap-lg"
    :class="
      density === 'compact' ? '[--cover-size:var(--size-row-compact)]' : '[--cover-size:var(--size-row)]'
    "
    :aria-labelledby="`${title.toLowerCase()}-title`"
    :aria-busy="releases.isPending.value || releases.isPlaceholderData.value"
  >
    <UiPageHeader
      eyebrow="Library"
      :title="title"
      :title-id="`${title.toLowerCase()}-title`"
      :description="libraryIsEmpty ? undefined : summaryLine"
    />

    <p v-if="downloadError" class="text-callout text-bad" role="alert">{{ downloadError }}</p>
    <UiSkeleton v-if="releases.isPending.value" shape="row" :lines="4" />
    <UiEmptyState
      v-else-if="releases.isError.value"
      icon="alert"
      role="alert"
      :title="`Could not load the ${title.toLowerCase()}`"
      body="The app's store did not answer. Restart the app; if it happens again, the log says why."
    />
    <UiEmptyState
      v-else-if="libraryIsEmpty"
      :icon="fixedScope === 'wantlist' ? 'bookmark' : 'album'"
      :title="emptyTitle"
      :body="emptyBody"
    />
    <template v-else-if="page">
      <!-- Status tabs, above the filters: the axis a collector thinks in, each with the count it would show. -->
      <UiTabRow :tabs="libraryTabItems" :current="currentTab" label="Library" />
      <div
        v-if="currentTab === 'not_hunted' && neverHuntedCount > 0"
        class="hunt-all flex flex-wrap items-center gap-sm"
      >
        <span class="text-callout text-fg-2"
          >These releases have never been hunted. Hunting all of them starts
          {{ neverHuntedCount }} searches.</span
        >
        <UiButton
          v-if="huntAllArmed"
          variant="primary"
          size="sm"
          icon="crosshair"
          :busy="huntMatching.isPending.value"
          @click="startHuntAll"
          >Hunt all {{ neverHuntedCount }}?</UiButton
        >
        <UiButton v-else size="sm" icon="crosshair" @click="startHuntAll"
          >Hunt all {{ neverHuntedCount }}</UiButton
        >
        <UiButton v-if="huntAllArmed" size="sm" @click="huntAllArmed = false">Cancel</UiButton>
      </div>
      <p v-if="huntMatching.error.value" role="alert">{{ errorMessage(huntMatching.error.value) }}</p>
      <p v-else-if="huntMatching.isSuccess.value" role="status">
        Started {{ huntMatching.data.value ?? 0 }} hunts.
      </p>
      <UiFilterRow label="Collection filters">
        <SearchSplit
          v-model:letter="letter"
          v-model:text="text"
          class="flex-[1_1_220px]"
          letter-label="First letter"
          :letter-options="letterOptions"
        />
        <UiSelect
          v-model="genre"
          label="Genre"
          hide-label
          size="sm"
          :options="genreOptions"
          :active="genre !== ''"
        />
        <UiSelect
          v-model="style"
          label="Style"
          hide-label
          size="sm"
          :options="styleOptions"
          :active="style !== ''"
        />
        <UiSelect
          v-model="decade"
          label="Decade"
          hide-label
          size="sm"
          :options="decadeOptions"
          :active="decade !== ''"
        />
        <UiButton
          v-if="page.total > 0"
          size="sm"
          :disabled="!filtersActive"
          class="max-shell:disabled:hidden"
          @click="clearFilters"
          >Clear filters</UiButton
        >
      </UiFilterRow>

      <!-- Order and density get their own line: a reader can tell a reorder from a filter without guessing. -->
      <UiSortControl v-model="sort" class="order" label="Sort by" :options="sortOptions">
        <!-- Row 4.5: how much of the list fits, without changing what the rows say. -->
        <UiSegmentedControl
          v-model="density"
          label="Row density"
          :options="densityOptions"
          @update:model-value="setDensity"
        />
      </UiSortControl>

      <UiEmptyState
        v-if="page.total === 0"
        icon="search"
        title="No releases match"
        body="Nothing in the library fits every filter."
      >
        <UiButton :disabled="!filtersActive" @click="clearFilters">Clear filters</UiButton>
      </UiEmptyState>
      <template v-else>
        <UiSelectionBar :count="selected.size" @clear="clearSelection">
          <span v-if="selectedHuntable.length !== selected.size" class="text-callout text-fg-2">
            {{ selectedHuntable.length }} to hunt
          </span>
          <UiButton
            variant="primary"
            size="sm"
            icon="crosshair"
            :disabled="selectedHuntable.length === 0"
            :busy="huntSelected.isPending.value"
            @click="startSelectedHunt"
            >Hunt selected</UiButton
          >
        </UiSelectionBar>
        <p v-if="huntResult" role="status">{{ huntResult }}</p>
        <p v-if="huntSelected.error.value" role="alert">{{ errorMessage(huntSelected.error.value) }}</p>

        <div
          class="rows-head grid items-center border-b-[length:var(--border-hairline)] border-line py-xs text-callout text-fg-3"
          :class="[ROW_GRID, density === 'compact' ? 'gap-sm' : 'gap-md']"
        >
          <span class="pick flex justify-center">
            <UiCheckbox
              :model-value="allOnPageSelected"
              label="Select every release on this page"
              hide-label
              @update:model-value="(on) => toggleAllOnPage(on === true)"
            />
          </span>
          <span class="cover" aria-hidden="true" />
          <span class="rec" aria-hidden="true">Release</span>
          <span class="state max-shell:hidden" aria-hidden="true">State</span>
          <span class="act max-shell:hidden" aria-hidden="true" />
        </div>
        <ul
          class="rows m-0 grid list-none divide-y divide-line p-0"
          :data-density="density"
          :aria-labelledby="`${title.toLowerCase()}-title`"
        >
          <li v-for="release in page.rows" :key="release.id">
            <UiListRow
              :to="{ name: 'release', params: { id: release.id } }"
              :thumb-url="release.thumbUrl"
              :artist="release.artist"
              :title="release.title"
              :state-headline="rowState(release).headline"
              :state-tone="rowState(release).tone"
              :action="rowAction(release)"
              :action-variant="actionVariant(release)"
              :action-disabled="acting === release.id"
              :density="density"
              reveal-action
              :class="ROW_GRID"
              @action="act(release)"
            >
              <template #pick>
                <UiCheckbox
                  :model-value="isSelected(release.id)"
                  :label="`Select ${release.artist} — ${release.title}`"
                  hide-label
                  @update:model-value="(on) => toggle(release.id, on === true)"
                />
              </template>
              <template #state>
                <TrackProgressBar :release="release" />
                <span
                  v-if="rowState(release).detail"
                  class="state-detail block truncate text-callout text-fg-3"
                  >{{ rowState(release).detail }}</span
                >
              </template>
            </UiListRow>
          </li>
        </ul>
        <nav
          v-if="filters.page > 1 || range.total > PAGE_SIZE"
          class="pager flex items-center justify-center gap-md"
          aria-label="Pages"
        >
          <UiButton size="sm" :disabled="filters.page <= 1" @click="goToPage(filters.page - 1)"
            >Previous</UiButton
          >
          <span>{{ range.from }}–{{ range.to }} of {{ range.total }}</span>
          <UiButton size="sm" :disabled="range.to >= range.total" @click="goToPage(filters.page + 1)"
            >Next</UiButton
          >
        </nav>
      </template>
    </template>
  </section>
</template>
