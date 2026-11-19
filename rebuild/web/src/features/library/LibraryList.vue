<script setup lang="ts">
import { keepPreviousData, useMutation, useQuery } from "@tanstack/vue-query";
import { computed, ref, watch, watchEffect } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";

import { lastLibraryQuery } from "@/app/last-library-query";
import { releaseKeys } from "@/app/queries";
import { releaseStatus } from "@/shared/release-status";
import { commands, type DecadeDto, errorMessage, type ReleaseRow as Row, type ScopeDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSegmentedControl, { type Segment } from "@/shared/ui/UiSegmentedControl.vue";
import UiSelect, { type SelectOption } from "@/shared/ui/UiSelect.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiSummaryStrip, { type SummaryCell } from "@/shared/ui/UiSummaryStrip.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";
import UiToolbar from "@/shared/ui/UiToolbar.vue";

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
  SCOPES,
  SORTS,
  STATUSES,
} from "./library-url";
import { rowAction, rowMeta, rowState } from "./row-text";

const props = defineProps<{
  /** The scope this page is: `wantlist` is its own destination, not a filter the Collection page offers. */
  fixedScope?: ScopeDto;
}>();

const route = useRoute();
const router = useRouter();

const filters = computed(() => {
  const read = parseLibraryQuery(route.query);
  return props.fixedScope === undefined ? read : { ...read, scope: props.fixedScope };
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
  if (route.name === "library") {
    lastLibraryQuery.value = route.query;
  }
});

const releases = useQuery({
  queryKey: computed(() => releaseKeys.list(listRequest(filters.value))),
  queryFn: ({ queryKey }) => commands.listReleases(queryKey[2]),
  placeholderData: keepPreviousData,
});

const page = computed(() => releases.data.value);

// A page past the end (releases removed, or an old link) moves to the last page that has rows.
watch(page, (current) => {
  if (current && !releases.isPlaceholderData.value && current.rows.length === 0 && filters.value.page > 1) {
    const last = Math.max(1, Math.ceil(current.total / PAGE_SIZE));
    void router.replace({ query: libraryQuery({ ...filters.value, page: last }) });
  }
});

/** Filters push a history entry so Back undoes them. Typing pushes one entry when a search starts and replaces it
 * after, so Back returns to the list before the search rather than replaying each key. */
const update = (change: Partial<LibraryFilters>, history: "push" | "replace" = "push") => {
  const query = libraryQuery({ ...filters.value, page: 1, ...change });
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

const scopeLabels = {
  collection: "Collection",
  wantlist: "Wantlist",
  other: "Other",
} as const satisfies Record<ScopeDto, string>;

/** The scope switch is the Collection page's alone: the Wantlist page is already one, and never widens. */
const scopeOptions = computed((): Segment<ScopeDto | "all">[] => {
  const counts = new Map(page.value?.facets.scopes.map((facet) => [facet.value, facet.count]));
  const all = [...counts.values()].reduce((sum, count) => sum + count, 0);
  return [
    { value: "all", label: "All", count: all },
    ...SCOPES.filter((value) => value !== "other" || counts.has(value) || filters.value.scope === value).map(
      (value) => ({ value, label: scopeLabels[value], count: counts.get(value) ?? 0 }),
    ),
  ];
});

const scope = computed({
  get: () => filters.value.scope ?? "all",
  set: (value: ScopeDto | "all") => {
    update({ scope: value === "all" ? null : value });
  },
});

/** Status tabs: the axis a collector thinks in, with the count each tab would show. Never a dropdown. */
const statusTabs = computed(() =>
  STATUSES.map((value) => ({
    value,
    label: releaseStatus[value].label,
    count: page.value?.facets.statuses.find((facet) => facet.value === value)?.count ?? 0,
  })),
);

const pickStatus = (value: string) => {
  update({ status: STATUSES.find((candidate) => candidate === value) ?? null });
};

/** Facets only list values with releases; the chosen value stays listed (at 0) so the chip can be un-picked. */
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

const sortLabels = {
  artist: "Artist",
  title: "Title",
  year: "Newest year",
  added: "Added to Discogs",
  searched: "Last searched",
} as const;
const sortOptions = SORTS.map((value) => ({ value, label: sortLabels[value] }));

const sort = computed({
  get: () => filters.value.sort,
  set: (value: (typeof SORTS)[number]) => {
    update({ sort: value });
  },
});

const range = computed(() => {
  const total = page.value?.total ?? 0;
  const from = (filters.value.page - 1) * PAGE_SIZE;
  return { from: from + 1, to: Math.min(from + PAGE_SIZE, total), total };
});

const goToPage = (number: number) => {
  void router.push({ query: libraryQuery({ ...filters.value, page: number }) });
};

const clearFilters = () => {
  void router.push({ query: libraryQuery({ ...DEFAULT_FILTERS, sort: filters.value.sort }) });
};

/** The one-row answer to "where am I", in the reference app's shape: what this list holds and how much of it is done. */
const summary = computed((): SummaryCell[] => {
  const current = page.value;
  if (!current) {
    return [];
  }
  const of = (status: (typeof STATUSES)[number]) =>
    current.facets.statuses.find((facet) => facet.value === status)?.count ?? 0;
  const wantlist = current.facets.scopes.find((facet) => facet.value === "wantlist")?.count ?? 0;
  const cells: SummaryCell[] = [
    { label: "Records", value: current.total, icon: "library", tone: "accent" },
    { label: "In library", value: of("complete"), icon: "album", tone: "ok" },
    { label: "Never hunted", value: of("not_hunted"), icon: "search", tone: "warn" },
  ];
  // On the Collection, how many are wanted is worth a cell of its own and is a link to that list.
  if (props.fixedScope === undefined && filters.value.scope !== "wantlist" && wantlist > 0) {
    cells.push({ label: "On your wantlist", value: wantlist, icon: "bookmark", to: { name: "wantlist" } });
  }
  return cells;
});

/** What "hunt these" would start: the not-hunted releases under every filter. The status facet ignores only the
 * status filter, so its not-hunted count is that number unless another status is chosen. */
const huntableCount = computed(() => {
  const status = filters.value.status;
  if (status !== null && status !== "not_hunted") {
    return 0;
  }
  return page.value?.facets.statuses.find((facet) => facet.value === "not_hunted")?.count ?? 0;
});

const huntMatching = useMutation({ mutationFn: () => commands.huntMatching(listRequest(filters.value)) });
const huntSelected = useMutation({ mutationFn: (ids: number[]) => commands.huntSelected(ids) });

/** Same threshold as today's app: above this, the user confirms before a bulk hunt starts. */
const BIG_HUNT = 50;
const confirmBulkHunt = ref(false);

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
  huntMatching.reset();
  huntSelected.reset();
  confirmBulkHunt.value = false;
  // A selection belongs to the list it was made in. Filters can hide the picked rows, and acting on ids the user can
  // no longer see is how a bulk action goes wrong.
  clearSelection();
});

const bulkHuntDisabled = computed(
  () => huntableCount.value === 0 || releases.isPlaceholderData.value || huntMatching.isPending.value,
);

const startBulkHunt = () => {
  if (huntableCount.value > BIG_HUNT && !confirmBulkHunt.value) {
    confirmBulkHunt.value = true;
    return;
  }
  confirmBulkHunt.value = false;
  huntMatching.mutate();
};

const huntResult = computed(() => {
  const started = huntSelected.data.value ?? huntMatching.data.value;
  return started === undefined
    ? undefined
    : `Started ${String(started)} ${started === 1 ? "hunt" : "hunts"}.`;
});

/** A release whose cover art 404s keeps its slot instead of showing a broken image. */
const hideBrokenThumb = (event: Event) => {
  const image = event.target as HTMLImageElement;
  image.style.visibility = "hidden";
};
/** The row's one action, sent as the command for its status. */
const acting = ref<number | null>(null);

const huntOne = useMutation({ mutationFn: (id: number) => commands.huntRelease(id) });
const stopOne = useMutation({ mutationFn: (id: number) => commands.stopHunt(id) });
const downloadOne = useMutation({ mutationFn: (id: number) => commands.downloadBest(id) });

const act = (release: Row) => {
  acting.value = release.id;
  const done = { onSettled: () => (acting.value = null) };
  switch (release.status) {
    case "not_hunted":
      huntOne.mutate(release.id, done);
      break;
    case "candidates_found":
      downloadOne.mutate(release.id, done);
      break;
    case "hunting":
      stopOne.mutate(release.id, done);
      break;
    // A row with no action is not clickable; nothing to send.
    case "complete":
    case "nothing_wanted":
    case "no_tracks":
    case "transferring":
      acting.value = null;
      break;
    default: {
      const unhandled: never = release.status;
      return unhandled;
    }
  }
};

const title = computed(() => {
  switch (props.fixedScope) {
    case "wantlist":
      return "Wantlist";
    case "other":
      return "Other";
    case "collection":
    case undefined:
      return "Library";
    default: {
      const unhandled: never = props.fixedScope;
      return unhandled;
    }
  }
});

const libraryIsEmpty = computed(() => page.value?.total === 0 && !isFiltered(filters.value));
const emptyTitle = computed(() =>
  props.fixedScope === "wantlist" ? "Your wantlist is empty" : "No releases yet",
);
const emptyBody = computed(() =>
  props.fixedScope === "wantlist"
    ? "Records you want on Discogs sync here with your collection. Add some there, then run a Discogs sync."
    : "Releases from your Discogs collection and wantlist appear here.",
);
</script>

<template>
  <section
    class="library"
    :aria-labelledby="`${title.toLowerCase()}-title`"
    :aria-busy="releases.isPending.value || releases.isPlaceholderData.value"
  >
    <UiPageHeader :title="title" :title-id="`${title.toLowerCase()}-title`">
      <template v-if="page && !libraryIsEmpty" #status>{{ page.total }} releases</template>
    </UiPageHeader>

    <!-- One-row answer to "where am I" before any control: the reference app's summary strip. -->
    <UiSummaryStrip v-if="page && !libraryIsEmpty" :cells="summary" />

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
      <nav class="status-tabs" aria-label="Status">
        <button
          type="button"
          class="status-tab"
          :aria-pressed="filters.status === null"
          @click="pickStatus('')"
        >
          All <span class="count">{{ page.total }}</span>
        </button>
        <button
          v-for="tab in statusTabs"
          :key="tab.value"
          type="button"
          class="status-tab"
          :aria-pressed="filters.status === tab.value"
          :disabled="tab.count === 0 && filters.status !== tab.value"
          @click="pickStatus(tab.value)"
        >
          {{ tab.label }} <span class="count">{{ tab.count }}</span>
        </button>
      </nav>

      <UiToolbar label="Library filters">
        <UiTextField
          v-model="text"
          class="search"
          label="Search artists and titles"
          hide-label
          type="search"
          size="sm"
          placeholder="Search"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
        />
        <UiSegmentedControl
          v-if="fixedScope === undefined"
          v-model="scope"
          label="Scope"
          :options="scopeOptions"
        />
        <UiSelect v-model="genre" label="Genre" hide-label size="sm" :options="genreOptions" />
        <UiSelect v-model="style" label="Style" hide-label size="sm" :options="styleOptions" />
        <UiSelect v-model="decade" label="Decade" hide-label size="sm" :options="decadeOptions" />
        <UiSelect v-model="letter" label="First letter" hide-label size="sm" :options="letterOptions" />
        <UiButton v-if="isFiltered(filters) && page.total > 0" size="sm" @click="clearFilters"
          >Clear filters</UiButton
        >
        <template #end>
          <UiSelect v-model="sort" label="Sort by" hide-label size="sm" :options="sortOptions" />
          <!-- Row 4.5: how much of the list fits, without changing what the rows say. -->
          <UiSegmentedControl
            v-model="density"
            label="Row density"
            :options="densityOptions"
            @update:model-value="setDensity"
          />
        </template>
      </UiToolbar>

      <UiEmptyState
        v-if="page.total === 0"
        icon="search"
        title="No releases match"
        body="Nothing in the library fits every filter."
      >
        <UiButton @click="clearFilters">Clear filters</UiButton>
      </UiEmptyState>
      <template v-else>
        <!-- The bulk bar: what the selection means and the one verb it can start. Selection is the row checkboxes. -->
        <div v-if="selected.size > 0" class="bulk" role="group" aria-label="Selection">
          <UiButton variant="plain" size="sm" @click="clearSelection"
            >Clear {{ selected.size }} selected</UiButton
          >
          <span class="bulk-count">{{ selectedHuntable.length }} not hunted</span>
          <span class="spacer" />
          <UiButton
            variant="primary"
            size="sm"
            icon="crosshair"
            :disabled="selectedHuntable.length === 0"
            :busy="huntSelected.isPending.value"
            @click="startSelectedHunt"
            >Hunt selected</UiButton
          >
        </div>
        <div v-else class="bulk" role="group" aria-label="Bulk actions">
          <span class="bulk-count">Hunt everything matching, {{ huntableCount }} releases</span>
          <span class="spacer" />
          <template v-if="confirmBulkHunt">
            <span role="alert">
              Queue {{ huntableCount.toLocaleString() }}? They are hunted two at a time, which takes a while.
            </span>
            <UiButton size="sm" @click="confirmBulkHunt = false">Back</UiButton>
            <UiButton variant="primary" size="sm" :busy="huntMatching.isPending.value" @click="startBulkHunt"
              >Queue {{ huntableCount.toLocaleString() }}</UiButton
            >
          </template>
          <UiButton
            v-else
            size="sm"
            icon="crosshair"
            :disabled="bulkHuntDisabled"
            :busy="huntMatching.isPending.value"
            @click="startBulkHunt()"
            >Hunt all matching · {{ huntableCount }}</UiButton
          >
        </div>
        <p v-if="huntResult" role="status">{{ huntResult }}</p>
        <p v-if="huntMatching.error.value" role="alert">{{ errorMessage(huntMatching.error.value) }}</p>
        <p v-if="huntSelected.error.value" role="alert">{{ errorMessage(huntSelected.error.value) }}</p>

        <div class="rows-head small muted">
          <span class="pick">
            <UiCheckbox
              :model-value="allOnPageSelected"
              label="Select every release on this page"
              hide-label
              @update:model-value="(on) => toggleAllOnPage(on === true)"
            />
          </span>
          <span class="cover" aria-hidden="true" />
          <span class="rec" aria-hidden="true">Release</span>
          <span class="state" aria-hidden="true">State</span>
          <span class="act" aria-hidden="true" />
        </div>
        <ul class="rows" :data-density="density" :aria-labelledby="`${title.toLowerCase()}-title`">
          <li v-for="release in page.rows" :key="release.id">
            <span class="pick">
              <UiCheckbox
                :model-value="isSelected(release.id)"
                :label="`Select ${release.artist} — ${release.title}`"
                hide-label
                @update:model-value="(on) => toggle(release.id, on === true)"
              />
            </span>
            <RouterLink class="row" :to="{ name: 'release', params: { id: release.id } }">
              <span class="cover">
                <img
                  v-if="release.thumbUrl"
                  :src="release.thumbUrl"
                  alt=""
                  loading="lazy"
                  @error="hideBrokenThumb"
                />
              </span>
              <span class="rec">
                <span class="rec-title"
                  ><strong>{{ release.artist }}</strong> — {{ release.title }}</span
                >
                <span class="rec-meta">{{ rowMeta(release) }}</span>
              </span>
              <!-- The state is said once: a dot in its tone, the phrase, and the evidence line under it. -->
              <span class="state">
                <span class="state-line" :data-tone="rowState(release).tone">
                  <span class="dot" aria-hidden="true" />
                  {{ rowState(release).headline }}
                </span>
                <span v-if="rowState(release).detail" class="state-detail">{{
                  rowState(release).detail
                }}</span>
              </span>
              <span class="act">
                <UiButton
                  v-if="rowAction(release)"
                  size="sm"
                  :variant="release.status === 'candidates_found' ? 'primary' : 'default'"
                  :disabled="acting === release.id"
                  @click.prevent.stop="act(release)"
                  >{{ rowAction(release) }}</UiButton
                >
              </span>
            </RouterLink>
          </li>
        </ul>
        <nav v-if="filters.page > 1 || range.total > PAGE_SIZE" class="pager" aria-label="Pages">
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

<style scoped>
.library {
  display: grid;
  gap: var(--space-lg);
}

.search {
  width: 220px;
}

.status-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.status-tab {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  padding: var(--space-2xs) var(--space-sm);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-fg-2);
  font: inherit;
  cursor: pointer;
}

/* A disabled tab is a status with nothing to show: it keeps its place so the row does not shift as counts change.
   Declared before the interactive state, the order stylelint's descending-specificity rule wants. */
.status-tab:disabled {
  color: var(--color-fg-3);
  cursor: default;
}

.status-tab:hover:not(:disabled) {
  background-color: var(--color-hover);
}

.status-tab[aria-pressed="true"] {
  background-color: var(--color-selected);
  color: var(--color-fg);
  font-weight: var(--font-weight-medium);
}

.count {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  font-variant-numeric: tabular-nums;
}

.bulk {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-2);
}

.bulk-count {
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
}

.spacer {
  flex: 1;
}

/* The row keeps today's grammar — cover, the record on two lines, the state, one action — with a checkbox in front. */
.rows-head,
.row {
  display: grid;
  grid-template-columns: 2rem var(--size-row) minmax(0, 1fr) minmax(9rem, 14rem) 8rem;
  align-items: center;
  gap: var(--space-md);
}

.rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.rows li {
  display: grid;
  grid-template-columns: 2rem minmax(0, 1fr);
  align-items: center;
}

.rows li + li {
  border-block-start: 1px solid var(--color-line);
}

.pick {
  display: flex;
  justify-content: center;
}

.row {
  grid-template-columns: var(--size-row) minmax(0, 1fr) minmax(9rem, 14rem) 8rem;
  min-height: var(--size-row);
  padding-block: var(--space-xs);
  color: inherit;
  text-decoration: none;
}

.row:hover {
  background: var(--color-hover);
}

.cover {
  display: block;
  width: var(--size-row);
  height: var(--size-row);
  border-radius: var(--radius-sm);
  background: var(--color-panel-2);
}

.cover img {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: var(--radius-sm);
  object-fit: cover;
}

.rec {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.rec-title,
.rec-meta,
.state-detail {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rec-meta,
.state-detail {
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

.state {
  display: grid;
  justify-items: start;
  gap: var(--space-2xs);
  min-width: 0;
}

/* A dot in the state's tone and the phrase. The pill was saying the same thing a second time. */
.state-line {
  display: inline-flex;
  align-items: center;
  gap: var(--space-sm);
  font-weight: var(--font-weight-medium);
}

.dot {
  width: var(--size-icon-sm);
  height: var(--size-icon-sm);
  border-radius: var(--radius-pill);
  background-color: var(--color-fg-3);
}

.state-line[data-tone="accent"] .dot {
  background-color: var(--color-accent);
}

.state-line[data-tone="ok"] .dot {
  background-color: var(--color-ok);
}

.state-line[data-tone="warn"] .dot {
  background-color: var(--color-warn);
}

.state-line[data-tone="bad"] .dot {
  background-color: var(--color-bad);
}

.act {
  display: flex;
  justify-content: flex-end;
}

.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-md);
}

/* Row 4.5: the compact density shortens the row and drops the second line. The row grammar — cover, release, state,
   action — is unchanged, which is the point: density is not a different list. */
.rows[data-density="compact"] .row {
  min-height: var(--size-row-compact);
  padding-block: 0;
}

.rows[data-density="compact"] .cover {
  width: var(--size-row-compact);
  height: var(--size-row-compact);
}

.rows[data-density="compact"] .rec-meta {
  display: none;
}
</style>
