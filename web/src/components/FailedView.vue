<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";

import type { ReleaseStatus } from "../../../src/db/schema.ts";
import type { FailureKind } from "../../../src/releases/failure-kind.ts";
import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import { fetchReleases } from "../api.ts";
import AppIcon from "./AppIcon.vue";
import ManualSearchForm from "./ManualSearchForm.vue";
import StatusPill from "./StatusPill.vue";

type FailedGroup = {
  status: ReleaseStatus;
  title: string;
  hint: string;
  matches: (item: ReleaseListItem) => boolean;
};

// Each error gets its own group and its own retry. Download errors and search errors need different work.
const GROUPS: FailedGroup[] = [
  {
    status: "failed",
    title: "Download error",
    hint: "A file was rejected, timed out or could not be moved. Retry download sends the failed files to other sources first.",
    matches: (item) => item.failureKind === "download",
  },
  {
    status: "failed",
    title: "Search error",
    hint: "The search errored or stopped. Retry search runs it again with the default terms.",
    matches: (item) => item.failureKind === "search",
  },
  {
    status: "no_good_match",
    // Not "No good match": the status pill already says that, and the title would read twice.
    title: "Nothing matched",
    hint: "The search finished, but no candidate passed the matching rules. Try other terms.",
    matches: (item) => item.status === "no_good_match",
  },
];

const RETRY_LABELS: Record<FailureKind, string> = {
  download: "Retry download",
  search: "Retry search",
};

const props = defineProps<{
  // True while a batch runs or starts. Blocks manual searches.
  busy: boolean;
  // Changes when the app has changed release statuses, so the list reloads.
  refreshToken: number;
  // Releases picked for a retry. Owned by the app, which runs the retry.
  selected: ReadonlySet<number>;
  // True while a bulk retry runs. Disables the retry buttons.
  bulkBusy: boolean;
  notice: string | null;
}>();

const emit = defineEmits<{
  search: [releaseId: number, query: string];
  retry: [releaseId: number];
  review: [releaseId: number];
  toggle: [releaseId: number];
  selectAll: [releaseIds: number[]];
}>();

const items = ref<ReleaseListItem[]>([]);
const loadError = ref<string | null>(null);
const loading = ref(false);
// One open editor at a time.
const editingReleaseId = ref<number | null>(null);

const groups = computed(() =>
  GROUPS.map((group) => ({
    ...group,
    items: items.value.filter((item) => group.matches(item)),
  })).filter((group) => group.items.length > 0),
);

const load = async (): Promise<void> => {
  loading.value = true;
  try {
    const result = await fetchReleases({ statuses: ["failed", "no_good_match"], limit: 500, offset: 0 });
    items.value = result.items;
    loadError.value = null;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    loading.value = false;
  }
};

const toggleEditor = (item: ReleaseListItem): void => {
  editingReleaseId.value = editingReleaseId.value === item.releaseId ? null : item.releaseId;
};

const closeEditor = (): void => {
  editingReleaseId.value = null;
};

watch(
  () => props.refreshToken,
  () => void load(),
);
onMounted(load);
</script>

<template>
  <section class="failed">
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <div v-if="items.length > 0" class="retry-bar">
      <span class="muted small">{{ items.length }} to retry or search again</span>
      <button type="button" class="link" @click="emit('selectAll', items.map((item) => item.releaseId))">
        Select all
      </button>
    </div>

    <section v-for="group in groups" :key="group.title" class="group">
      <div class="group-head">
        <h2 class="group-title">
          <StatusPill :status="group.status" />
          {{ group.title }}
          <span class="count">{{ group.items.length }}</span>
        </h2>
        <button type="button" class="link" @click="emit('selectAll', group.items.map((item) => item.releaseId))">
          Select all
        </button>
      </div>
      <p class="muted small">{{ group.hint }}</p>
      <ul class="releases">
        <li
          v-for="item in group.items"
          :key="item.releaseId"
          class="item"
          :class="{ 'is-selected': selected.has(item.releaseId) }"
        >
          <div class="head">
            <input
              type="checkbox"
              class="pick"
              :checked="selected.has(item.releaseId)"
              :aria-label="`Select ${item.artist} ${item.title}`"
              @change="emit('toggle', item.releaseId)"
            />
            <span class="main">
              <strong>{{ item.artist }}</strong> — {{ item.title }}
              <span class="meta">
                {{ item.catalogNumber }}
                <template v-if="item.label"> · {{ item.label }}</template>
              </span>
            </span>
            <span class="actions">
              <button
                v-if="item.failureKind"
                type="button"
                class="compact"
                :aria-label="`${RETRY_LABELS[item.failureKind]}: ${item.artist} ${item.title}`"
                :disabled="busy || bulkBusy"
                @click="emit('retry', item.releaseId)"
              >
                <AppIcon name="refresh" />
                {{ RETRY_LABELS[item.failureKind] }}
              </button>
              <button
                type="button"
                class="compact"
                :aria-expanded="editingReleaseId === item.releaseId"
                :aria-label="`Search again: ${item.artist} ${item.title}`"
                :disabled="busy"
                @click="toggleEditor(item)"
              >
                <AppIcon name="search" />
                Search again
              </button>
              <button
                type="button"
                class="compact"
                :aria-label="`Choose a candidate for ${item.artist} ${item.title}`"
                :disabled="!item.hasCandidates"
                @click="emit('review', item.releaseId)"
              >
                <AppIcon name="list" />
                Choose
              </button>
            </span>
          </div>

          <p v-if="item.statusMessage" class="error small">{{ item.statusMessage }}</p>
          <p class="small">
            <span class="muted">Last searched for: </span>
            <span v-if="item.lastSearchQuery" class="terms">{{ item.lastSearchQuery }}</span>
            <span v-else class="muted">nothing yet</span>
          </p>

          <ManualSearchForm
            v-if="editingReleaseId === item.releaseId"
            :initial-query="item.lastSearchQuery ?? ''"
            :busy="busy"
            @submit="(query) => emit('search', item.releaseId, query)"
            @cancel="closeEditor"
          />
        </li>
      </ul>
    </section>
    <p v-if="!loading && !loadError && groups.length === 0" class="muted">No failed releases.</p>
  </section>
</template>

<style scoped>
.group {
  margin-top: 20px;
}
.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.group-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.retry-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
}
.notice {
  margin-top: 12px;
}
.releases {
  list-style: none;
  padding: 0;
  margin: 0;
  border-top: 1px solid var(--border);
}
.item {
  border-bottom: 1px solid var(--border);
  padding: 10px 4px;
  font-size: 14px;
}
.item.is-selected {
  background: #f3f8ff;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}
.pick {
  margin: 3px 0 0;
  flex-shrink: 0;
}
.main {
  flex: 1;
  min-width: 0;
}
.meta {
  display: block;
  color: var(--muted);
  font-size: 12px;
}
.actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
.terms {
  font-family: ui-monospace, monospace;
  font-size: 12px;
  word-break: break-all;
  margin: 4px 0 0;
}
.small {
  font-size: 12px;
  margin: 4px 0 0;
}
.muted {
  color: var(--muted);
}
</style>
