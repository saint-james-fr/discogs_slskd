<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { RouterLink } from "vue-router";

import { releaseKeys } from "@/app/queries";
import { commands, type ListRequest } from "@/shared/ipc";
import { transferLine } from "@/shared/transfer-text";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import { releaseStatus } from "@/shared/release-status";

const listRequest: ListRequest = {
  scope: null,
  status: "transferring",
  genre: null,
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

const details = useQuery({
  queryKey: computed(() => ["transfers", "details", rows.value.map((row) => row.id)]),
  enabled: computed(() => rows.value.length > 0),
  queryFn: async () => {
    const releases = await Promise.all(rows.value.map((row) => commands.getRelease(row.id)));
    return releases.flatMap((release, index) => {
      if (!release) {
        return [];
      }
      return release.activeTransfers.map((transfer) => ({
        releaseId: rows.value[index]?.id,
        title: rows.value[index]?.title,
        artist: rows.value[index]?.artist,
        transfer,
      }));
    });
  },
});

const lines = computed(() => details.data.value ?? []);
</script>

<template>
  <section class="transfers" aria-labelledby="transfers-title">
    <UiPageHeader title="Transfers" title-id="transfers-title" />
    <UiSkeleton v-if="page.isPending.value || details.isPending.value" shape="text" :lines="4" />
    <UiEmptyState
      v-else-if="page.isError.value"
      icon="alert"
      title="Could not load transfers"
      body="The app's store did not answer."
      role="alert"
    />
    <UiEmptyState
      v-else-if="lines.length === 0"
      icon="download"
      title="Nothing is downloading"
      body="Queue tracks from a release that has candidates."
    />
    <ul v-else class="list">
      <li
        v-for="(entry, index) in lines"
        :key="`${String(entry.releaseId)}-${entry.transfer.position}-${String(index)}`"
      >
        <RouterLink :to="{ name: 'release', params: { id: entry.releaseId } }">
          {{ entry.artist }} — {{ entry.title }}
        </RouterLink>
        <span class="detail">{{ transferLine(entry.transfer) }}</span>
        <UiPill tone="accent">{{ releaseStatus.transferring.label }}</UiPill>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.transfers {
  display: grid;
  gap: var(--space-lg);
}

.list {
  display: grid;
  gap: var(--space-md);
  padding: 0;
  list-style: none;
}

.list li {
  display: grid;
  gap: var(--space-xs);
}

.detail {
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}
</style>
