<script setup lang="ts">
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { useRoute } from "vue-router";

import { releaseKeys } from "@/app/queries";
import { commands, errorMessage, type ActiveTransferDto, type ListRequest } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiListRow from "@/shared/ui/UiListRow.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiProgress from "@/shared/ui/UiProgress.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTabRow, { type TabItem } from "@/shared/ui/UiTabRow.vue";
import { transferLine, transferProgress } from "@/shared/transfer-text";

import {
  inTab,
  isTransferTab,
  narrowestTab,
  TAB_ORDER,
  type TransferTab,
  tabEmpty,
  tabText,
} from "./transfers-url";

const route = useRoute();

/** The open tab. In the address, so a link to "what failed" or Back to where you were both work. */
const activeTab = computed((): TransferTab => {
  const named = route.query.tab;
  return typeof named === "string" && isTransferTab(named) ? named : "downloading";
});

const listRequest: ListRequest = {
  scope: null,
  status: "transferring",
  incomplete: false,
  genre: null,
  style: null,
  decade: null,
  letter: null,
  text: null,
  sort: "artist",
  offset: 0,
  limit: 100,
};

const page = useQuery({
  queryKey: releaseKeys.list(listRequest),
  queryFn: () => commands.listReleases(listRequest),
  // A release_changed burst invalidates this list often; keep the last good page so a failed refetch
  // does not blank Transfers while the dock still shows the same transferring count.
  placeholderData: keepPreviousData,
});

const rows = computed(() => page.data.value?.rows ?? []);

/** One line per transfer. The transfers live on the release, so the page reads each one it listed. */
const details = useQuery({
  queryKey: computed(() => ["transfers", "details", rows.value.map((row) => row.id)]),
  enabled: computed(() => rows.value.length > 0),
  placeholderData: keepPreviousData,
  queryFn: async () => {
    // One release failing under load must not wipe every line (Promise.all would).
    const settled = await Promise.allSettled(rows.value.map((row) => commands.getRelease(row.id)));
    return settled.flatMap((result, index) => {
      const row = rows.value[index];
      if (result.status !== "fulfilled" || !result.value || !row) {
        return [];
      }
      return result.value.activeTransfers.map((transfer) => ({ row, transfer }));
    });
  },
});

type Line = { row: (typeof rows.value)[number]; transfer: ActiveTransferDto };
const lines = computed((): Line[] => details.data.value ?? []);

/** The counts are transfers, not releases: "2 queued" means two files waiting at a peer. */
const counts = computed((): Record<TransferTab, number> => {
  const count = (tab: TransferTab) => lines.value.filter((line) => inTab(line.transfer.state, tab)).length;
  return { downloading: count("downloading"), queued: count("queued") };
});

const shown = computed(() =>
  lines.value.filter((line) => narrowestTab(line.transfer.state) === activeTab.value),
);

/** Cancel one file; its siblings keep running. */
const client = useQueryClient();
const cancel = useMutation({
  mutationFn: (line: Line) => commands.cancelTransfer(line.row.id, line.transfer.position),
  onSuccess: () => {
    void client.invalidateQueries({ queryKey: ["transfers", "details"] });
    void client.invalidateQueries({ queryKey: releaseKeys.lists() });
  },
});

/** The states as the shared tab row: each its own address, each with its file count. */
const tabItems = computed((): TabItem[] =>
  TAB_ORDER.map((tab) => ({
    key: tab,
    label: tabText[tab],
    to: { name: "transfers", query: { tab } },
    count: counts.value[tab],
  })),
);

const empty = computed(() => tabEmpty[activeTab.value]);
/** Skeleton only when there is nothing to show yet — not on every background refetch. */
const loading = computed(
  () =>
    (page.isPending.value && page.data.value === undefined) ||
    (rows.value.length > 0 && details.isPending.value && lines.value.length === 0),
);
/**
 * Full-page error only with no usable payload (same posture as ReleasePage). A notice-storm refetch that
 * fails while previous data is still in the cache must not replace Queued with "store did not answer".
 */
const loadFailed = computed(
  () =>
    (page.isError.value && page.data.value === undefined) ||
    (details.isError.value && lines.value.length === 0 && rows.value.length > 0),
);

/** The shared row: cover, the record and the transfer reason, then the one action. */
const rowGrid = "grid-cols-[var(--size-row)_minmax(0,1fr)_auto]";
</script>

<template>
  <section class="transfers grid gap-lg" aria-labelledby="transfers-title" :aria-busy="loading">
    <UiPageHeader
      eyebrow="Hunt"
      title="Transfers"
      title-id="transfers-title"
      description="What is moving, and what is waiting at a peer."
    />
    <UiTabRow :tabs="tabItems" :current="activeTab" label="Transfer state" />
    <UiSkeleton v-if="loading" shape="text" :lines="4" />
    <UiEmptyState
      v-else-if="loadFailed"
      icon="alert"
      title="Could not load transfers"
      body="The app's store did not answer."
      role="alert"
    />
    <UiEmptyState v-else-if="shown.length === 0" icon="download" :title="empty.title" :body="empty.body" />
    <TransitionGroup
      v-else
      tag="ul"
      name="transfer-row"
      class="list m-0 grid list-none divide-y divide-line p-0"
    >
      <li v-for="line in shown" :key="`${String(line.row.id)}-${line.transfer.position}`">
        <UiListRow
          :to="{ name: 'release', params: { id: line.row.id } }"
          :thumb-url="line.row.thumbUrl"
          :artist="line.row.artist"
          :title="line.row.title"
          reveal-action
          :class="rowGrid"
        >
          <template #meta>
            <span class="flex min-w-0 items-center gap-md max-shell:flex-wrap">
              <span class="min-w-0 truncate">{{ transferLine(line.transfer) }}</span>
              <!-- Only once bytes are moving: a queued file has no percentage, and an indeterminate rail beside
                   "Queued at peer" reads as stalled progress. The line's own words say what it is waiting for. -->
              <UiProgress
                v-if="line.transfer.state.kind === 'in_progress'"
                variant="bar"
                class="w-[120px] shrink-0 max-shell:w-full"
                :label="`${line.transfer.position} from ${line.transfer.peer}`"
                :value="transferProgress(line.transfer)?.value"
                :max="transferProgress(line.transfer)?.max"
              />
            </span>
          </template>
          <template #trailing>
            <UiButton
              size="sm"
              variant="plain"
              class="max-shell:min-h-(--size-tap)"
              :disabled="cancel.isPending.value"
              @click.prevent.stop="cancel.mutate(line)"
              >Cancel</UiButton
            >
          </template>
        </UiListRow>
      </li>
    </TransitionGroup>
    <p v-if="cancel.error.value" role="alert">{{ errorMessage(cancel.error.value) }}</p>
  </section>
</template>

<style scoped>
/* A file finishing or failing should not vanish from under the eye: it fades and lifts first, then the list
   reflows. The row keeps its space while it leaves, so the rows below only move once it is invisible. */
.transfer-row-leave-active,
.transfer-row-enter-active {
  transition:
    opacity var(--duration-normal) var(--ease-out),
    transform var(--duration-normal) var(--ease-out);
}

.transfer-row-leave-to {
  opacity: 0;
  transform: translateX(-6px);
}

.transfer-row-enter-from {
  opacity: 0;
  transform: translateX(6px);
}
</style>
