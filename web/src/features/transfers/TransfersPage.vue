<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";

import { releaseKeys } from "@/app/queries";
import { commands, errorMessage, type ActiveTransferDto, type ListRequest } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTabRow, { type TabItem } from "@/shared/ui/UiTabRow.vue";
import { transferLine } from "@/shared/transfer-text";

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
});

const rows = computed(() => page.data.value?.rows ?? []);

/** One line per transfer. The transfers live on the release, so the page reads each one it listed. */
const details = useQuery({
  queryKey: computed(() => ["transfers", "details", rows.value.map((row) => row.id)]),
  enabled: computed(() => rows.value.length > 0),
  queryFn: async () => {
    const releases = await Promise.all(rows.value.map((row) => commands.getRelease(row.id)));
    return releases.flatMap((release, index) => {
      const row = rows.value[index];
      return release && row ? release.activeTransfers.map((transfer) => ({ row, transfer })) : [];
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
const loading = computed(() => page.isPending.value || (rows.value.length > 0 && details.isPending.value));
</script>

<template>
  <section class="transfers" aria-labelledby="transfers-title" :aria-busy="loading">
    <UiPageHeader title="Transfers" title-id="transfers-title" />
    <UiTabRow :tabs="tabItems" :current="activeTab" label="Transfer state" />
    <UiSkeleton v-if="loading" shape="text" :lines="4" />
    <UiEmptyState
      v-else-if="page.isError.value"
      icon="alert"
      title="Could not load transfers"
      body="The app's store did not answer."
      role="alert"
    />
    <UiEmptyState v-else-if="shown.length === 0" icon="download" :title="empty.title" :body="empty.body" />
    <ul v-else class="list">
      <li v-for="line in shown" :key="`${String(line.row.id)}-${line.transfer.position}`">
        <RouterLink class="rec" :to="{ name: 'release', params: { id: line.row.id } }">
          <span class="rec-title"
            ><strong>{{ line.row.artist }}</strong> — {{ line.row.title }}</span
          >
          <span class="rec-meta">{{ transferLine(line.transfer) }}</span>
        </RouterLink>
        <span class="act">
          <RouterLink class="open" :to="{ name: 'release', params: { id: line.row.id } }">Open</RouterLink>
          <UiButton
            size="sm"
            variant="plain"
            :disabled="cancel.isPending.value"
            @click.prevent.stop="cancel.mutate(line)"
            >Cancel</UiButton
          >
        </span>
      </li>
    </ul>
    <p v-if="cancel.error.value" role="alert">{{ errorMessage(cancel.error.value) }}</p>
  </section>
</template>

<style scoped>
.transfers {
  display: grid;
  gap: var(--space-lg);
}

.list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}

.list li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-md);
  min-height: var(--size-row);
  padding-block: var(--space-xs);
}

.list li + li {
  border-block-start: 1px solid var(--color-line);
}

.rec {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
  color: inherit;
  text-decoration: none;
}

.rec-title,
.rec-meta {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rec-meta {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.act {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-sm);
}

.open {
  color: var(--color-accent);
  font-size: var(--font-size-callout);
  text-decoration: none;
}
</style>
