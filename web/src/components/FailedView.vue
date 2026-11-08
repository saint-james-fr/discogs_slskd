<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";

import type { FailureKind } from "../../../src/releases/failure-kind.ts";
import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import { fetchReleases } from "../api.ts";
import AppIcon from "./AppIcon.vue";
import ManualSearchForm from "./ManualSearchForm.vue";

type FailedGroup = {
  key: FailureKind;
  label: string;
  // One line for the whole group, shown under the tabs. The tab already names it.
  hint: string;
  matches: (item: ReleaseListItem) => boolean;
};

// Two kinds of failure, two different jobs. No good match is not one of them: nothing failed there, and it lives in
// the Collection's "No match" tab.
const GROUPS: FailedGroup[] = [
  {
    key: "download",
    label: "Download errors",
    hint: "A file was rejected, timed out or could not be moved. Retry download re-queues its failed files and sends them to other sources first. Search again looks for a whole new source.",
    matches: (item) => item.failureKind === "download",
  },
  {
    key: "search",
    label: "Search errors",
    hint: "The search errored or stopped before it finished. Retry search opens the terms, so you can fix them before running it again.",
    matches: (item) => item.failureKind === "search",
  },
];

const ALL_KEY = "all";
const KIND_LABEL: Record<FailureKind, string> = { download: "Download error", search: "Search error" };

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
// One open terms editor at a time.
const editingReleaseId = ref<number | null>(null);
const activeKey = ref<string>(ALL_KEY);

// Every item is in exactly one group, so the tab counts add up to the list length.
const groupIndex = computed(() => {
  const index = new Map<number, number>();
  for (const item of items.value) {
    const found = GROUPS.findIndex((group) => group.matches(item));
    if (found !== -1) index.set(item.releaseId, found);
  }
  return index;
});

const countsByGroup = computed(() => {
  const counts = GROUPS.map(() => 0);
  for (const index of groupIndex.value.values()) counts[index] = (counts[index] ?? 0) + 1;
  return counts;
});

const activeGroup = computed(() => GROUPS.find((group) => group.key === activeKey.value) ?? null);
// One kind of error needs no tabs: there is nothing to switch between.
const hasSeveralKinds = computed(() => countsByGroup.value.filter((count) => count > 0).length > 1);
const onlyGroup = computed(() =>
  hasSeveralKinds.value ? null : (GROUPS.find((_, index) => (countsByGroup.value[index] ?? 0) > 0) ?? null),
);
// The line under the tabs. With a single kind it is that kind's own line, which explains the retry on the page.
const activeHint = computed(() => {
  if (activeGroup.value !== null) return activeGroup.value.hint;
  if (onlyGroup.value !== null) return onlyGroup.value.hint;
  return "Every failed release, download errors first. Each kind is retried in its own way; select releases to retry them together.";
});

// A group that emptied out after a refresh falls back to All rather than showing an empty page.
watch(countsByGroup, (counts) => {
  const index = GROUPS.findIndex((group) => group.key === activeKey.value);
  if (index !== -1 && counts[index] === 0) activeKey.value = ALL_KEY;
});

// Sorted by group, then by the artist order the server sent. Array.prototype.sort is stable, so within a group the
// artist order survives untouched.
const visibleItems = computed(() => {
  const selectedIndex = GROUPS.findIndex((group) => group.key === activeKey.value);
  return items.value
    .filter((item) => selectedIndex === -1 || groupIndex.value.get(item.releaseId) === selectedIndex)
    .sort(
      (a, b) =>
        (groupIndex.value.get(a.releaseId) ?? GROUPS.length) - (groupIndex.value.get(b.releaseId) ?? GROUPS.length),
    );
});

const load = async (): Promise<void> => {
  loading.value = true;
  try {
    const result = await fetchReleases({ status: "failed", limit: 500, offset: 0 });
    items.value = result.items;
    loadError.value = null;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    loading.value = false;
  }
};

// A search error has nothing to retry as-is: the terms are what to change, so its retry is the editor.
const toggleEditor = (item: ReleaseListItem): void => {
  editingReleaseId.value = editingReleaseId.value === item.releaseId ? null : item.releaseId;
};

const closeEditor = (): void => {
  editingReleaseId.value = null;
};

const submitSearch = (releaseId: number, query: string): void => {
  editingReleaseId.value = null;
  emit("search", releaseId, query);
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

    <div v-if="hasSeveralKinds" class="filter-panel">
      <div class="filter-row">
        <span id="failed-filter" class="filter-label">Group</span>
        <nav class="tabs" aria-labelledby="failed-filter">
          <button
            type="button"
            :class="{ active: activeKey === ALL_KEY }"
            :aria-pressed="activeKey === ALL_KEY"
            @click="activeKey = ALL_KEY"
          >
            All <span class="count">{{ items.length }}</span>
          </button>
          <template v-for="(group, index) in GROUPS" :key="group.key">
            <button
              v-if="(countsByGroup[index] ?? 0) > 0"
              type="button"
              :class="{ active: activeKey === group.key }"
              :aria-pressed="activeKey === group.key"
              @click="activeKey = group.key"
            >
              {{ group.label }} <span class="count">{{ countsByGroup[index] }}</span>
            </button>
          </template>
        </nav>
      </div>
    </div>

    <div v-if="items.length > 0" class="list-head">
      <p class="hint">{{ activeHint }}</p>
      <div class="list-actions">
        <button type="button" class="link" @click="emit('selectAll', visibleItems.map((item) => item.releaseId))">
          Select all
        </button>
      </div>
    </div>

    <ul v-if="visibleItems.length > 0" class="releases">
      <li
        v-for="item in visibleItems"
        :key="item.releaseId"
        class="item"
        :class="{ 'is-selected': selected.has(item.releaseId) }"
      >
        <div class="row">
          <input
            type="checkbox"
            class="pick"
            :checked="selected.has(item.releaseId)"
            :aria-label="`Select ${item.artist} ${item.title}`"
            @change="emit('toggle', item.releaseId)"
          />
          <span class="main">
            <span class="title"><strong>{{ item.artist }}</strong> — {{ item.title }}</span>
            <span class="meta">
              {{ item.catalogNumber }}
              <template v-if="item.label"> · {{ item.label }}</template>
            </span>
            <!-- The reason, tinted by kind: red for a download error, amber for a search that errored. The kind is
                 named only when one list mixes both; a tabbed or single-kind list already says it above. -->
            <span
              v-if="item.statusMessage"
              class="reason"
              :class="item.failureKind === 'download' ? 'tone-failed' : 'tone-attention'"
            >
              <strong v-if="hasSeveralKinds && activeKey === ALL_KEY && item.failureKind">
                {{ KIND_LABEL[item.failureKind] }} ·
              </strong>
              {{ item.statusMessage }}
            </span>
          </span>
          <span class="actions">
            <button
              v-if="item.failureKind === 'download'"
              type="button"
              class="primary compact"
              :aria-label="`Retry download: ${item.artist} ${item.title}`"
              :disabled="busy || bulkBusy"
              @click="emit('retry', item.releaseId)"
            >
              <AppIcon name="refresh" />
              Retry download
            </button>
            <button
              type="button"
              class="compact"
              :class="{ primary: item.failureKind === 'search' }"
              :aria-expanded="editingReleaseId === item.releaseId"
              :aria-label="`${item.failureKind === 'search' ? 'Retry search' : 'Search again'}: ${item.artist} ${item.title}`"
              :disabled="busy"
              @click="toggleEditor(item)"
            >
              <AppIcon name="search" />
              {{ item.failureKind === "search" ? "Retry search" : "Search again" }}
            </button>
            <button
              v-if="item.hasCandidates"
              type="button"
              class="compact"
              :aria-label="`Choose a candidate for ${item.artist} ${item.title}`"
              @click="emit('review', item.releaseId)"
            >
              <AppIcon name="list" />
              Choose
            </button>
          </span>
        </div>

        <div v-if="editingReleaseId === item.releaseId" class="editor">
          <ManualSearchForm
            :initial-query="item.lastSearchQuery ?? ''"
            :busy="busy"
            @submit="(query) => submitSearch(item.releaseId, query)"
            @cancel="closeEditor"
          />
        </div>
      </li>
    </ul>
    <p v-else-if="!loading" class="muted empty">
      {{ items.length === 0 ? "No failed releases." : "Nothing in this group." }}
    </p>
  </section>
</template>

<style scoped>
.releases {
  list-style: none;
  padding: 0;
  margin: 10px 0 0;
  border-top: 1px solid var(--border);
}
.item {
  border-bottom: 1px solid var(--border);
  transition: background-color 0.12s ease;
}
.item:hover {
  background: var(--hover);
}
.item.is-selected {
  background: #f3f8ff;
}
.row {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  align-items: start;
  gap: 10px;
  padding: 8px 4px;
  font-size: 14px;
}
.pick {
  margin: 3px 0 0;
}
.main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.meta {
  color: var(--muted);
  font-size: 12px;
}
/* The reason the release is here, tinted by kind. Calm enough to scan a page of them, still the loudest text. */
.reason {
  margin-top: 4px;
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.reason strong {
  font-weight: 600;
}
/* Buttons wrap under the text on a narrow window instead of squeezing the release to a sliver. */
.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
  max-width: 340px;
}
@media (max-width: 720px) {
  .row {
    grid-template-columns: 24px minmax(0, 1fr);
  }
  .actions {
    grid-column: 2;
    justify-content: flex-start;
    max-width: none;
  }
}
.editor {
  padding: 0 4px 10px 38px;
}
.muted {
  color: var(--muted);
}
.empty {
  margin: 10px 0 0;
  font-size: 13px;
}
</style>
