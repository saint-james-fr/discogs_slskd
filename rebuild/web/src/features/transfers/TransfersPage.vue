<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";

import { releaseKeys } from "@/app/queries";
import { commands, type ActiveTransferDto, type ListRequest } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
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
  return typeof named === "string" && isTransferTab(named) ? named : "active";
});

const listRequest: ListRequest = {
  scope: null,
  status: "transferring",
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
  return { active: count("active"), queued: count("queued"), downloading: count("downloading") };
});

const shown = computed(() =>
  activeTab.value === "active"
    ? lines.value
    : lines.value.filter((line) => narrowestTab(line.transfer.state) === activeTab.value),
);

const empty = computed(() => tabEmpty[activeTab.value]);
const loading = computed(() => page.isPending.value || (rows.value.length > 0 && details.isPending.value));
</script>

<template>
  <section class="transfers" aria-labelledby="transfers-title" :aria-busy="loading">
    <UiPageHeader title="Transfers" title-id="transfers-title">
      <template v-if="lines.length > 0" #status>
        {{ lines.length }} {{ lines.length === 1 ? "file" : "files" }}
      </template>
    </UiPageHeader>
    <nav class="tabs" aria-label="Transfer state">
      <RouterLink
        v-for="tab in TAB_ORDER"
        :key="tab"
        class="tab"
        :to="{ name: 'transfers', query: tab === 'active' ? {} : { tab } }"
        :aria-current="activeTab === tab ? 'page' : undefined"
      >
        <span>{{ tabText[tab] }}</span>
        <span class="tab-count">{{ counts[tab] }}</span>
      </RouterLink>
    </nav>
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
        <UiPill :tone="line.transfer.state.kind === 'in_progress' ? 'accent' : 'info'">
          {{ tabText[narrowestTab(line.transfer.state)] }}
        </UiPill>
        <span class="act"><UiButton size="sm" variant="plain">Open</UiButton></span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.transfers {
  display: grid;
  gap: var(--space-lg);
}

.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.tab {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-sm);
  color: var(--color-fg-2);
  text-decoration: none;
}

.tab:hover {
  background: var(--color-hover);
}

.tab[aria-current="page"] {
  background: var(--color-selected);
  color: var(--color-fg);
  font-weight: var(--font-weight-medium);
}

.tab-count {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  font-variant-numeric: tabular-nums;
}

.list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}

.list li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 5rem;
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
  justify-content: flex-end;
}
</style>
