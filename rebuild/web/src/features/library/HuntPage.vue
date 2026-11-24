<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";

import { releaseKeys } from "@/app/queries";
import { commands, errorMessage, type ListRequest, type ReleaseRow } from "@/shared/ipc";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiReleaseRow from "@/shared/ui/UiReleaseRow.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTabRow, { type TabItem } from "@/shared/ui/UiTabRow.vue";

import { DEFAULT_FILTERS, listRequest } from "./library-url";
import { rowMeta, rowState } from "./row-text";

const props = defineProps<{ status?: string }>();

const HUNT_STATUSES = ["hunting", "candidates_found"] as const;
type HuntStatus = (typeof HUNT_STATUSES)[number];

const isHuntStatus = (value: string | undefined): value is HuntStatus =>
  value === "hunting" || value === "candidates_found";

const current = computed((): HuntStatus => (isHuntStatus(props.status) ? props.status : "hunting"));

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
</script>

<template>
  <section class="hunts" aria-labelledby="hunts-title" :aria-busy="releases.isPending.value">
    <UiPageHeader title="Active hunts" title-id="hunts-title">
      <template v-if="page" #status>{{ page.total }} releases</template>
    </UiPageHeader>
    <p class="note">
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
    <ul v-else-if="page" class="rows" :aria-label="current === 'hunting' ? 'Hunting' : 'Sources found'">
      <li v-for="release in page.rows" :key="release.id">
        <UiReleaseRow
          :to="{ name: 'release', params: { id: release.id } }"
          :thumb-url="release.thumbUrl"
          :artist="release.artist"
          :title="release.title"
          :meta="meta(release)"
          action="Open"
          action-plain
        />
      </li>
    </ul>
  </section>
</template>

<style scoped>
.hunts {
  display: grid;
  gap: var(--space-lg);
}

.note {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.rows li + li {
  border-block-start: 1px solid var(--color-line);
}
</style>
