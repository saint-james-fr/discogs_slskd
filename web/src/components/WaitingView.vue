<script setup lang="ts">
import { computed, ref, watch } from "vue";

import type { ReleaseListItem } from "../../../src/releases/list-releases.ts";
import type { ReleaseStatus } from "../../../src/db/schema.ts";
import type { IconName } from "../icons.ts";
import AppIcon from "./AppIcon.vue";
import ReleaseRow from "./ReleaseRow.vue";

const props = defineProps<{
  // Releases queued for search, being searched, or with candidates to pick from.
  items: ReleaseListItem[];
  // Matches the whole waiting list, which can be longer than items.
  total: number;
  // What the search queue is doing right now.
  queueLabel: string;
  notice: string | null;
  // True while a bulk download runs. Disables the bulk button.
  bulkBusy: boolean;
}>();

const emit = defineEmits<{
  review: [releaseId: number];
  remove: [releaseIds: number[]];
  downloadBest: [];
  downloadBestRelease: [releaseId: number];
  // One release whose candidates disagree, so its row opens the resolution dialog.
  resolve: [releaseId: number];
}>();

// A release whose candidates cannot be sent blindly: every one is below the quality floor, or another tier holds
// more files than the top-ranked one and the user has to choose (see src/search/resolution.ts).
const isProblematic = (item: ReleaseListItem): boolean =>
  item.allCandidatesBelowFloor || item.hasContestedCandidates;

type Section = {
  key: string;
  title: string;
  hint: string;
  icon: IconName;
  selectable: boolean;
  // "resolve" makes a row click open the resolution dialog: the only useful action for a release nobody can pick
  // for, since the ranking is exactly what cannot settle it.
  rowClick: "review" | "resolve";
  // Shown only when it holds rows: these are overflow groups, not places the waiting list usually lives in.
  optional?: boolean;
  matches: (item: ReleaseListItem) => boolean;
};

// Candidates come first. They are reviewed, not batch-selected, so their rows take no selection.
// The two overflow groups follow, because Download best handles the plain ones without the user reading them.
const SECTIONS: Section[] = [
  {
    key: "candidates_found",
    title: "Candidates found",
    hint: "Download best takes the top-ranked candidate of each release. Choose to pick another, or remove it from search.",
    icon: "check",
    selectable: false,
    rowClick: "review",
    matches: (item) =>
      item.status === "candidates_found" && !item.allCandidatesBelowFloor && !item.hasContestedCandidates,
  },
  {
    key: "candidates_low_quality",
    title: "Low quality",
    hint: "Every candidate is below your quality floor in Settings, so Download best leaves these alone. Pick one as a fallback, or remove it from search.",
    icon: "alert",
    selectable: false,
    rowClick: "review",
    optional: true,
    matches: (item) => item.status === "candidates_found" && item.allCandidatesBelowFloor,
  },
  {
    key: "candidates_contested",
    title: "Needs tracklist resolution",
    hint: "The top-ranked candidate is missing files another one has, in another quality. Compare the tracklist and say which trade-off you want.",
    icon: "list",
    selectable: false,
    rowClick: "resolve",
    optional: true,
    matches: (item) =>
      item.status === "candidates_found" && item.hasContestedCandidates && !item.allCandidatesBelowFloor,
  },
  {
    key: "search_queued",
    title: "Queued for search",
    hint: "Waiting for its turn in the search queue.",
    icon: "clock",
    selectable: true,
    rowClick: "review",
    matches: (item) => item.status === "search_queued",
  },
  {
    key: "searching",
    title: "Searching",
    hint: "Asking peers on the network. Removing it stops the search.",
    icon: "search",
    selectable: true,
    rowClick: "review",
    matches: (item) => item.status === "searching",
  },
];

const sections = computed(() =>
  SECTIONS.map((section) => ({
    ...section,
    items: props.items.filter(section.matches),
  })).filter((section) => section.optional !== true || section.items.length > 0),
);

const selected = ref<Set<number>>(new Set());
const selectedCount = computed(() => selected.value.size);

// The sections whose rows carry a checkbox. Only the search queue is batch-removable; candidates are picked by hand.
const SELECTABLE_STATUSES: ReleaseStatus[] = ["search_queued", "searching"];

// Drops releases that left the list or moved to a non-selectable section, for example after they were removed from search.
watch(
  () => props.items,
  (items) => {
    const listed = new Set(
      items.filter((item) => SELECTABLE_STATUSES.includes(item.status)).map((item) => item.releaseId),
    );
    selected.value = new Set([...selected.value].filter((releaseId) => listed.has(releaseId)));
  },
);

const toggle = (releaseId: number): void => {
  const next = new Set(selected.value);
  if (next.has(releaseId)) {
    next.delete(releaseId);
  } else {
    next.add(releaseId);
  }
  selected.value = next;
};

const selectAll = (items: ReleaseListItem[]): void => {
  selected.value = new Set([...selected.value, ...items.map((item) => item.releaseId)]);
};

const clearSelection = (): void => {
  selected.value = new Set();
};

const removeSelected = (): void => {
  if (selectedCount.value === 0) return;
  emit("remove", [...selected.value]);
};
</script>

<template>
  <section class="waiting">
    <p class="muted queue-line" role="status">{{ queueLabel }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <section v-for="section in sections" :key="section.key" class="group" :aria-labelledby="`waiting-${section.key}`">
      <div class="group-head">
        <h2 :id="`waiting-${section.key}`" class="group-title">
          <AppIcon :name="section.icon" class="group-icon" />
          {{ section.title }} <span class="count">{{ section.items.length }}</span>
        </h2>
        <div class="group-actions">
          <button
            v-if="section.key === 'candidates_found' && section.items.length > 0"
            type="button"
            class="primary"
            :disabled="bulkBusy"
            @click="emit('downloadBest')"
          >
            <AppIcon name="download" />
            Download best candidates
          </button>
          <button
            v-if="section.selectable && section.items.length > 0"
            type="button"
            class="link"
            @click="selectAll(section.items)"
          >
            Select all
          </button>
        </div>
      </div>
      <p class="muted small">{{ section.hint }}</p>
      <ul v-if="section.items.length > 0" class="releases">
        <ReleaseRow
          v-for="item in section.items"
          :key="item.releaseId"
          :item="item"
          :selectable="section.selectable"
          :selected="selected.has(item.releaseId)"
          :search-busy="false"
          :removable="true"
          :review-on-row-click="true"
          :best-candidate-action="true"
          :download-busy="bulkBusy"
          @toggle="toggle(item.releaseId)"
          @review="section.rowClick === 'resolve' ? emit('resolve', item.releaseId) : emit('review', item.releaseId)"
          @remove="emit('remove', [item.releaseId])"
          @download-best="emit('downloadBestRelease', item.releaseId)"
          @resolve="emit('resolve', item.releaseId)"
        />
      </ul>
      <p v-else class="muted small">Nothing here.</p>
    </section>

    <p v-if="total > items.length" class="muted small">Showing {{ items.length }} of {{ total }}.</p>

    <div v-if="selectedCount > 0" class="selection-bar" role="region" aria-label="Selected releases">
      <span>{{ selectedCount }} selected</span>
      <button type="button" @click="clearSelection">
        <AppIcon name="x" />
        Clear
      </button>
      <button type="button" class="danger" @click="removeSelected">
        <AppIcon name="minus-circle" />
        Remove from search
      </button>
    </div>
  </section>
</template>

<style scoped>
.queue-line {
  margin: 12px 0 0;
}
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
  gap: 6px;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  white-space: nowrap;
}
.group-icon {
  color: var(--accent-text);
}
.group-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
  white-space: nowrap;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 12px;
  margin: 4px 0 0;
}
.releases {
  list-style: none;
  padding: 0;
  margin: 6px 0 0;
  border-top: 1px solid var(--border);
}
.selection-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 12px 16px;
  background: var(--surface);
  border-top: 1px solid var(--border-strong);
  box-shadow: 0 -6px 18px rgba(31, 35, 40, 0.05);
  font-size: 14px;
}
</style>
