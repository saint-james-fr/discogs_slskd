<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from "vue";

import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import { fetchReleases } from "../api.ts";
import { useListDensity } from "../use-list-density.ts";
import { useVirtualWindowList } from "../use-virtual-window-list.ts";
import AppIcon from "./AppIcon.vue";
import ListActionBar from "./ListActionBar.vue";
import ReleaseRow from "./ReleaseRow.vue";

const HANDLING_LIMIT = 500;

const { listCompact, listRowHeight } = useListDensity();

const props = defineProps<{
  refreshToken: number;
  bulkBusy: boolean;
  notice: string | null;
}>();

const emit = defineEmits<{
  retry: [releaseId: number];
  review: [releaseId: number];
}>();

const items = ref<ReleaseListItem[]>([]);
const loadError = ref<string | null>(null);
const loading = ref(false);

const handlingDetail = (item: ReleaseListItem): string => {
  const attempt = item.autoRetryCount;
  const parts = [`Auto-retry attempt ${attempt} of 5`];
  if (item.autoRetriedAt !== null) parts.push("waiting for the next try");
  if (item.statusMessage !== null && item.statusMessage.trim() !== "") parts.push(item.statusMessage);
  return parts.join(" · ");
};

const rowsForList = computed(() =>
  items.value.map((item) => ({
    ...item,
    next: {
      ...item.next,
      detail: handlingDetail(item),
    },
  })),
);

const listRef = useTemplateRef<HTMLUListElement>("handlingList");
const { slice: visibleSlice, totalHeight: listHeight, rowOffset } = useVirtualWindowList(rowsForList, listRef, {
  itemHeight: listRowHeight,
});

const virtualRowStyle = (topPx: number): Record<string, string> => ({
  position: "absolute",
  top: `${topPx}px`,
  left: "0",
  right: "0",
});

const load = async (): Promise<void> => {
  loading.value = true;
  try {
    const result = await fetchReleases({
      lane: "handling",
      limit: HANDLING_LIMIT,
      offset: 0,
      facets: false,
    });
    items.value = result.items;
    loadError.value = null;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    loading.value = false;
  }
};

watch(
  () => props.refreshToken,
  () => void load(),
);
onMounted(load);
</script>

<template>
  <section class="handling">
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <ListActionBar
      v-if="items.length > 0"
      hint="Failed downloads the timer will retry on its own. Retry now starts the attempt budget over."
      :density="true"
    />

    <ul
      v-if="items.length > 0"
      ref="handlingList"
      class="releases virtual-list"
      :style="{ height: `${listHeight}px` }"
    >
      <ReleaseRow
        v-for="entry in visibleSlice"
        :key="entry.data.releaseId"
        :style="virtualRowStyle(rowOffset(entry.index))"
        :item="entry.data"
        :selectable="false"
        :selected="false"
        :search-busy="false"
        :download-busy="bulkBusy"
        :compact="listCompact"
        :review-on-row-click="true"
        @retry="emit('retry', entry.data.releaseId)"
        @review="emit('review', entry.data.releaseId)"
      />
    </ul>
    <div v-else-if="!loading" class="empty-state" role="status">
      <div class="empty-state-icon" aria-hidden="true">
        <AppIcon name="refresh" />
      </div>
      <p class="empty-state-title">Nothing to handle</p>
      <p class="empty-state-body muted">No releases are on auto-retry right now.</p>
    </div>
  </section>
</template>

<style scoped>
.empty {
  margin: 10px 0 0;
  font-size: 13px;
}
</style>
