<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";

import { releaseKeys } from "@/app/queries";
import { commands, errorMessage, type ListRequest, type ReleaseRow } from "@/shared/ipc";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiListRow from "@/shared/ui/UiListRow.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTabRow, { type TabItem } from "@/shared/ui/UiTabRow.vue";

import { DEFAULT_FILTERS, listRequest } from "./library-url";
import { rowMeta, rowState } from "./row-text";

const props = defineProps<{ status?: string }>();

const HUNT_STATUSES = ["candidates_found", "hunting"] as const;
type HuntStatus = (typeof HUNT_STATUSES)[number];

const isHuntStatus = (value: string | undefined): value is HuntStatus =>
  value === "hunting" || value === "candidates_found";

const current = computed((): HuntStatus => (isHuntStatus(props.status) ? props.status : "candidates_found"));

const request = computed((): ListRequest =>
  listRequest({ ...DEFAULT_FILTERS, status: current.value, page: 1 }),
);

const releases = useQuery({
  queryKey: computed(() => releaseKeys.list(request.value)),
  queryFn: ({ queryKey }) => commands.listReleases(queryKey[2]),
});

const page = computed(() => releases.data.value);

const tabs = computed((): TabItem[] => {
  const count = (status: HuntStatus) =>
    page.value?.facets.statuses.find((facet) => facet.value === status)?.count ?? 0;
  return HUNT_STATUSES.map((status) => ({
    key: status,
    label: status === "hunting" ? "Hunting" : "Sources found",
    to: { name: "hunts", params: { status } },
    count: count(status),
  }));
});

const meta = (release: ReleaseRow) => {
  const state = rowState(release);
  return [state.headline, state.detail, rowMeta(release)].filter(Boolean).join(" · ");
};

/** The shared row, with Hunt's three tracks. */
const rowGrid = "grid-cols-[var(--size-row)_minmax(0,1fr)_auto]";
</script>

<template>
  <section class="hunts grid gap-lg" aria-labelledby="hunts-title" :aria-busy="releases.isPending.value">
    <UiPageHeader title="Active hunts" title-id="hunts-title" />
    <p class="note m-0 text-callout text-fg-3">
      Releases the app is looking for now. Never hunted and Skipped releases stay in the Library.
    </p>
    <UiTabRow :tabs="tabs" :current="current" label="Hunt state" />
    <UiEmptyState
      v-if="releases.isError.value"
      icon="alert"
      role="alert"
      title="Could not load the hunts"
      :body="errorMessage(releases.error.value)"
    />
    <UiSkeleton v-else-if="releases.isPending.value" shape="row" :lines="3" />
    <UiEmptyState
      v-else-if="page && page.rows.length === 0"
      icon="search"
      :title="current === 'hunting' ? 'Nothing is hunting' : 'No sources waiting'"
      :body="
        current === 'hunting'
          ? 'Hunt a release from the Library and it will appear here while it runs.'
          : 'Releases with a source to download will appear here.'
      "
    />
    <ul
      v-else-if="page"
      class="rows m-0 grid list-none divide-y divide-line p-0"
      :aria-label="current === 'hunting' ? 'Hunting' : 'Sources found'"
    >
      <li v-for="release in page.rows" :key="release.id">
        <UiListRow
          :to="{ name: 'release', params: { id: release.id } }"
          :thumb-url="release.thumbUrl"
          :artist="release.artist"
          :title="release.title"
          :meta="meta(release)"
          action="Open"
          action-variant="plain"
          :class="rowGrid"
        />
      </li>
    </ul>
  </section>
</template>
