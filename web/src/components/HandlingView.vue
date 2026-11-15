<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from "vue";

import { failureDetail } from "../../../src/releases/failure-reason.ts";
import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import { DEFAULT_MAX_AUTO_RETRY_ATTEMPTS } from "../../../src/settings/auto-retry-settings.ts";
import { fetchReleases, fetchSettings } from "../api.ts";
import { duplicateShellNotice, errorMessageFor } from "../format.ts";
import { useListDensity } from "../use-list-density.ts";
import { useVirtualWindowList } from "../use-virtual-window-list.ts";
import AppIcon from "./AppIcon.vue";
import ListActionBar from "./ListActionBar.vue";
import ReleaseRow from "./ReleaseRow.vue";

const HANDLING_LIMIT = 500;

const { listCompact, listRowHeight } = useListDensity();

const props = defineProps<{
  refreshToken: number;
  notice: string | null;
}>();

const emit = defineEmits<{
  retry: [releaseId: number];
  review: [releaseId: number];
  resolve: [releaseId: number];
  // The first response for this page, so the shell can drop the skeleton it raised for the switch.
  loaded: [];
}>();

const items = ref<ReleaseListItem[]>([]);
const loadError = ref<string | null>(null);
const loading = ref(false);
const retryMaxAttempts = ref(DEFAULT_MAX_AUTO_RETRY_ATTEMPTS);

// The row already says the download stopped, so this line only adds how far the automatic retries have got and
// why. The message goes through failureDetail so a row never shows the raw error the server stored.
const handlingDetail = (item: ReleaseListItem): string => {
  const why = failureDetail(item.statusMessage, item.failureReason);
  const tries = `Try ${item.autoRetryCount} of ${retryMaxAttempts.value}`;
  return why === "" ? tries : `${tries} · ${why}`;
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
const { slice: visibleSlice, listStyle, rowStyle } = useVirtualWindowList(rowsForList, listRef, {
  itemHeight: listRowHeight,
});

const visibleNotice = computed(() => {
  const notice = props.notice;
  if (notice === null || duplicateShellNotice(notice, loadError.value)) return null;
  return notice;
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
    loadError.value = errorMessageFor(error);
  } finally {
    loading.value = false;
    emit("loaded");
  }
};

watch(
  () => props.refreshToken,
  () => void load(),
);
onMounted(() => {
  void load();
  void fetchSettings()
    .then((settings) => {
      retryMaxAttempts.value = settings.autoRetry.maxAttempts;
    })
    .catch(() => undefined);
});
</script>

<template>
  <section class="handling">
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
    <p v-if="visibleNotice" class="notice" role="status">{{ visibleNotice }}</p>

    <ListActionBar v-if="items.length > 0" :density="true" />

    <ul
      v-if="items.length > 0"
      ref="handlingList"
      class="releases virtual-list"
      :style="listStyle"
    >
      <ReleaseRow
        v-for="entry in visibleSlice"
        :key="entry.data.releaseId"
        :style="rowStyle(entry.index)"
        :item="entry.data"
        :selectable="false"
        :selected="false"
        :search-busy="false"
        :compact="listCompact"
        :review-on-row-click="true"
        @retry="emit('retry', entry.data.releaseId)"
        @review="emit('review', entry.data.releaseId)"
        @resolve="emit('resolve', entry.data.releaseId)"
      />
    </ul>
    <div v-else-if="!loading" class="empty-state" role="status">
      <div class="empty-state-icon" aria-hidden="true">
        <AppIcon name="refresh" />
      </div>
      <p class="empty-state-title">Nothing retrying</p>
      <p class="empty-state-body muted">No download is waiting for another go.</p>
    </div>
  </section>
</template>

<style scoped>
.empty {
  margin: 10px 0 0;
  font-size: 13px;
}
</style>
