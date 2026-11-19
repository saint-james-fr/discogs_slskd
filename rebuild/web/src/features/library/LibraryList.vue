<script setup lang="ts">
import { keepPreviousData, useMutation, useQuery } from "@tanstack/vue-query";
import { computed, ref, watch, watchEffect } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";

import { lastLibraryQuery } from "@/app/last-library-query";
import { releaseKeys } from "@/app/queries";
import { commands, type DecadeDto, errorMessage, type ReleaseRow as Row, type ScopeDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSegmentedControl, { type Segment } from "@/shared/ui/UiSegmentedControl.vue";
import UiSelect, { type SelectOption } from "@/shared/ui/UiSelect.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";
import UiToolbar from "@/shared/ui/UiToolbar.vue";
import { releaseStatus } from "@/shared/release-status";

import {
  DEFAULT_FILTERS,
  decadeParam,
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
import { readDensity, storeDensity, type Density } from "./density";
import { rowAction, rowMeta, rowState } from "./row-text";

const route = useRoute();
const router = useRouter();

const filters = computed(() => parseLibraryQuery(route.query));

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

/** Collection and wantlist are always offered, at 0 when nothing matches, so the chosen one stays visible and the
 * control keeps its shape as filters change. "Other" (neither list) only shows when it has releases or is chosen. */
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

const statusOptions = computed((): SelectOption<string>[] => {
  const counts = new Map(page.value?.facets.statuses.map((facet) => [facet.value, facet.count]));
  return [
    { value: "", label: "Any status" },
    ...STATUSES.filter((value) => counts.has(value) || value === filters.value.status).map((value) => ({
      value,
      label: `${releaseStatus[value].label} (${String(counts.get(value) ?? 0)})`,
    })),
  ];
});

const status = computed({
  get: () => filters.value.status ?? "",
  set: (value: string) => {
    update({ status: STATUSES.find((candidate) => candidate === value) ?? null });
  },
});

/** Facets only list values with releases; the chosen value stays listed (at 0) so the select can show it. */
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
  added: "Recently added",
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

/** Same threshold as today's app: above this, the user confirms before a bulk hunt starts. */
const BIG_HUNT = 50;
const confirmBulkHunt = ref(false);

watch(filters, () => {
  huntMatching.reset();
  confirmBulkHunt.value = false;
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
  const started = huntMatching.data.value;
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

const libraryIsEmpty = computed(() => page.value?.total === 0 && !isFiltered(filters.value));
</script>

<template>
  <section
    class="library"
    aria-labelledby="library-title"
    :aria-busy="releases.isPending.value || releases.isPlaceholderData.value"
  >
    <UiPageHeader title="Library" title-id="library-title">
      <template v-if="page && !libraryIsEmpty" #status>{{ page.total }} releases</template>
      <template v-if="page && !libraryIsEmpty" #actions>
        <div v-if="confirmBulkHunt" class="bulk-confirm" role="alert">
          <p>
            Queue {{ huntableCount.toLocaleString() }} releases for search? They will be hunted two at a time,
            which takes a while.
          </p>
          <div class="bulk-confirm-actions">
            <UiButton
              variant="primary"
              icon="crosshair"
              :busy="huntMatching.isPending.value"
              @click="startBulkHunt"
              >Queue {{ huntableCount.toLocaleString() }} hunts</UiButton
            >
            <UiButton @click="confirmBulkHunt = false">Back</UiButton>
          </div>
        </div>
        <UiButton
          v-else
          icon="crosshair"
          :disabled="bulkHuntDisabled"
          :busy="huntMatching.isPending.value"
          @click="startBulkHunt()"
          >{{
            huntableCount === 0 ? "Nothing to hunt here" : `Hunt ${String(huntableCount)} not hunted`
          }}</UiButton
        >
      </template>
    </UiPageHeader>
    <p v-if="huntResult" role="status">{{ huntResult }}</p>
    <p v-if="huntMatching.error.value" role="alert">{{ errorMessage(huntMatching.error.value) }}</p>
    <UiSkeleton v-if="releases.isPending.value" shape="row" :lines="4" />
    <UiEmptyState
      v-else-if="releases.isError.value"
      icon="alert"
      role="alert"
      title="Could not load the library"
      body="The app's store did not answer. Restart the app; if it happens again, the log says why."
    />
    <UiEmptyState
      v-else-if="libraryIsEmpty"
      icon="album"
      title="No releases yet"
      body="Releases from your Discogs collection and wantlist appear here."
    />
    <template v-else-if="page">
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
        <UiSegmentedControl v-model="scope" label="Scope" :options="scopeOptions" />
        <UiSelect v-model="status" label="Status" hide-label size="sm" :options="statusOptions" />
        <UiSelect v-model="genre" label="Genre" hide-label size="sm" :options="genreOptions" />
        <UiSelect v-model="decade" label="Decade" hide-label size="sm" :options="decadeOptions" />
        <UiSelect v-model="letter" label="First letter" hide-label size="sm" :options="letterOptions" />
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
        <div class="rows-head small muted" aria-hidden="true">
          <span class="cover" />
          <span class="rec">Release</span>
          <span class="state">State</span>
          <span class="act" />
        </div>
        <ul class="rows" :data-density="density" aria-labelledby="library-title">
          <li v-for="release in page.rows" :key="release.id">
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
              <span class="state">
                <UiPill :tone="rowState(release).tone">{{ rowState(release).headline }}</UiPill>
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

.status {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

/* The row keeps today's grammar: cover, the record on two lines, the state, and one action at the end. */
.rows-head,
.row {
  display: grid;
  grid-template-columns: var(--size-row) minmax(0, 1fr) minmax(9rem, 14rem) 8rem;
  align-items: center;
  gap: var(--space-md);
}

.rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.rows li + li {
  border-block-start: 1px solid var(--color-line);
}

.row {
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

.bulk-confirm,
.bulk-confirm-actions {
  display: grid;
  gap: var(--space-md);
}

.bulk-confirm-actions {
  grid-auto-flow: column;
  justify-content: end;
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
