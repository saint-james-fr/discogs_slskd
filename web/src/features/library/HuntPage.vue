<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import { releaseKeys } from "@/app/queries";
import { commands, errorMessage, type ListRequest, type ReleaseRow } from "@/shared/ipc";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiListRow from "@/shared/ui/UiListRow.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTabRow, { type TabItem } from "@/shared/ui/UiTabRow.vue";

import { DEFAULT_FILTERS, listRequest } from "./library-url";
import { queueOptimistically, rollBackRow } from "./optimistic-download";
import { isAllGreen, rowMeta, rowState } from "./row-text";
import TrackProgressBar from "./TrackProgressBar.vue";

const props = defineProps<{ status?: string }>();

/** Sources found, then its all-green subset, then the hunts still looking. */
type HuntTab = "candidates_found" | "all_green" | "hunting";

const isHuntTab = (value: string | undefined): value is HuntTab =>
  value === "candidates_found" || value === "all_green" || value === "hunting";

const current = computed((): HuntTab => (isHuntTab(props.status) ? props.status : "candidates_found"));

/** The API knows three statuses; "all green" is candidates found with every missing track covered above the floor. */
const apiStatus = (tab: HuntTab) => (tab === "hunting" ? "hunting" : "candidates_found");

const request = computed((): ListRequest =>
  listRequest({ ...DEFAULT_FILTERS, status: apiStatus(current.value), page: 1 }),
);

const releases = useQuery({
  queryKey: computed(() => releaseKeys.list(request.value)),
  queryFn: ({ queryKey }) => commands.listReleases(queryKey[2]),
});

/** First load only: refetches keep the previous tab's rows via the global placeholder. */
const huntsLoading = computed(() => releases.isLoading.value);
const huntsBusy = computed(() => huntsLoading.value || releases.isFetching.value);

/**
 * The candidates list, always: it is the all-green tab's rows and the source of its count, even while another tab
 * is open. On the two candidates tabs this is the same query key, so vue-query serves it without a second fetch.
 */
const candidateRequest = computed((): ListRequest =>
  listRequest({ ...DEFAULT_FILTERS, status: "candidates_found", page: 1 }),
);

const candidates = useQuery({
  queryKey: computed(() => releaseKeys.list(candidateRequest.value)),
  queryFn: ({ queryKey }) => commands.listReleases(queryKey[2]),
});

const page = computed(() => releases.data.value);

/** The candidates that are one click from a full download. The page lists at most 100 candidates. */
const allGreen = computed(() => (candidates.data.value?.rows ?? []).filter(isAllGreen));

/** Releases clicked but not yet confirmed by a server page: kept visible so the list does not move under the pointer. */
const queued = ref(new Set<number>());

/**
 * What the tab lists. A queued row stops being all green at once, but stays in place (with no action) until a
 * server page no longer contains it, so a second click at the same spot cannot hit the next release.
 */
const shown = computed((): ReleaseRow[] => {
  if (current.value !== "all_green") {
    return page.value?.rows ?? [];
  }
  const rows = candidates.data.value?.rows ?? [];
  return rows.filter((row) => isAllGreen(row) || queued.value.has(row.id));
});

// The server is the truth: a queued row is forgotten once the page no longer holds it, or holds it back in a state
// the optimistic write did not claim.
watch(
  () => candidates.data.value,
  (candidate) => {
    for (const id of [...queued.value]) {
      const row = candidate?.rows.find((entry) => entry.id === id);
      if (!row || row.status !== "transferring") {
        queued.value.delete(id);
      }
    }
  },
);

const tabs = computed((): TabItem[] => {
  const count = (status: "candidates_found" | "hunting") =>
    page.value?.facets.statuses.find((facet) => facet.value === status)?.count ?? 0;
  const items: { key: HuntTab; label: string; count: number }[] = [
    { key: "candidates_found", label: "Sources found", count: count("candidates_found") },
    { key: "all_green", label: "All green", count: allGreen.value.length },
    { key: "hunting", label: "Hunting", count: count("hunting") },
  ];
  return items.map((item) => ({
    ...item,
    to: { name: "hunts", params: { status: item.key } },
  }));
});

/** Queue every missing track's best above-floor source. The all-green tab's one verb. */
const client = useQueryClient();
const downloadOne = useMutation({ mutationFn: (id: number) => commands.downloadBest(id) });
const downloadError = ref<string | null>(null);

// A refusal belongs to the list it happened on, not to the next tab the user opens.
watch(current, () => {
  downloadError.value = null;
});

const download = (release: ReleaseRow) => {
  downloadError.value = null;
  queued.value.add(release.id);
  // The row turns Downloading in this frame: the command commits that same state before it answers.
  const snapshot = queueOptimistically(client, release.id);
  downloadOne.mutate(release.id, {
    onError: (error) => {
      // A refusal commits nothing: put the row back now, then refresh what else the store shows.
      queued.value.delete(release.id);
      rollBackRow(client, snapshot, release.id);
      void client.invalidateQueries({ queryKey: releaseKeys.lists() });
      downloadError.value = `Could not download ${release.artist} — ${release.title}: ${errorMessage(error)}`;
    },
  });
};

const emptyTitle = computed(() => {
  switch (current.value) {
    case "hunting":
      return "Nothing is hunting";
    case "all_green":
      return "Nothing is all green";
    case "candidates_found":
      return "No sources waiting";
    default: {
      const unhandled: never = current.value;
      return unhandled;
    }
  }
});

const emptyBody = computed(() => {
  switch (current.value) {
    case "hunting":
      return "Hunt a release from the Library and it will appear here while it runs.";
    case "all_green":
      return "A release lands here once every wanted track has a source above your quality floor, ready to download in one click.";
    case "candidates_found":
      return "Releases with a source to download will appear here.";
    default: {
      const unhandled: never = current.value;
      return unhandled;
    }
  }
});

const listLabel = computed(
  () =>
    ({
      candidates_found: "Sources found",
      all_green: "All green",
      hunting: "Hunting",
    })[current.value],
);

/** The shared row, with Hunt's four tracks: art, record, track bar and the action cell the row always keeps. */
const rowGrid =
  "grid-cols-[var(--size-row)_minmax(0,1fr)_minmax(12.5rem,14rem)_8rem] max-shell:grid-cols-[2.25rem_minmax(0,1fr)_auto]";
</script>

<template>
  <section class="hunts grid gap-lg" aria-labelledby="hunts-title" :aria-busy="huntsBusy">
    <UiPageHeader
      eyebrow="Hunt"
      title="Active hunts"
      title-id="hunts-title"
      description="Releases the app is looking for now. Never hunted and Skipped releases stay in the Library."
    />
    <UiTabRow :tabs="tabs" :current="current" label="Hunt state" />
    <p v-if="downloadError" class="text-callout text-bad" role="alert">{{ downloadError }}</p>
    <UiEmptyState
      v-if="releases.isError.value"
      icon="alert"
      role="alert"
      title="Could not load the hunts"
      :body="errorMessage(releases.error.value)"
    />
    <UiSkeleton v-else-if="huntsLoading" shape="row" :lines="3" />
    <UiEmptyState v-else-if="shown.length === 0" icon="search" :title="emptyTitle" :body="emptyBody" />
    <ul v-else class="rows m-0 grid list-none divide-y divide-line p-0" :aria-label="listLabel">
      <li v-for="release in shown" :key="release.id">
        <UiListRow
          :to="{ name: 'release', params: { id: release.id } }"
          :thumb-url="release.thumbUrl"
          :artist="release.artist"
          :title="release.title"
          :meta="rowMeta(release)"
          :state-headline="rowState(release).headline"
          :state-tone="rowState(release).tone"
          :action="current === 'all_green' ? 'Download' : undefined"
          :action-variant="'primary'"
          :action-disabled="queued.has(release.id)"
          :reveal-action="current === 'all_green'"
          :class="rowGrid"
          @action="download(release)"
        >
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
  </section>
</template>
