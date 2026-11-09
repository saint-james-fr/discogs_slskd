<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";

import type { ReleaseStatus } from "../../../src/db/schema.ts";
import type { SelectionFilter } from "../../../src/releases/list-releases.ts";
import { type AutoHuntSnapshot, type BatchFilter, fetchAutoHunt, patchAutoHunt } from "../api.ts";
import { errorMessageFor } from "../format.ts";
import { STATUS_LABELS } from "../status-labels.ts";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  refreshToken: number;
}>();

const soulseekConfigured = ref(true);

const snapshot = ref<AutoHuntSnapshot | null>(null);
const loading = ref(true);
const saving = ref(false);
const error = ref<string | null>(null);

const searchText = ref("");
const statusFilter = ref<ReleaseStatus | "all">("all");

const editable = computed(() => snapshot.value !== null && !snapshot.value.enabled);

const applyFilterToForm = (filter: SelectionFilter): void => {
  searchText.value = filter.q ?? "";
  statusFilter.value = filter.status ?? "all";
};

const buildFilter = (): BatchFilter => {
  const filter: BatchFilter = {};
  const q = searchText.value.trim();
  if (q !== "") filter.q = q;
  if (statusFilter.value !== "all") filter.status = statusFilter.value;
  return filter;
};

const load = async (): Promise<void> => {
  loading.value = true;
  try {
    const data = await fetchAutoHunt();
    snapshot.value = data;
    applyFilterToForm(data.filter);
    soulseekConfigured.value = true;
    error.value = null;
  } catch (cause) {
    const message = errorMessageFor(cause);
    if (message.toLowerCase().includes("soulseek")) {
      soulseekConfigured.value = false;
      snapshot.value = null;
    }
    error.value = message;
  } finally {
    loading.value = false;
  }
};

const saveFilter = async (): Promise<void> => {
  if (!editable.value) return;
  saving.value = true;
  try {
    snapshot.value = await patchAutoHunt({ filter: buildFilter() });
    error.value = null;
  } catch (cause) {
    error.value = errorMessageFor(cause);
  } finally {
    saving.value = false;
  }
};

const toggleEnabled = async (): Promise<void> => {
  if (snapshot.value === null) return;
  saving.value = true;
  try {
    if (!snapshot.value.enabled) {
      snapshot.value = await patchAutoHunt({ filter: buildFilter() });
    }
    snapshot.value = await patchAutoHunt({ enabled: !snapshot.value.enabled });
    error.value = null;
  } catch (cause) {
    error.value = errorMessageFor(cause);
  } finally {
    saving.value = false;
  }
};

const statusOptions: { value: ReleaseStatus | "all"; label: string }[] = [
  { value: "all", label: "Default (huntable)" },
  { value: "not_searched", label: STATUS_LABELS.not_searched },
  { value: "no_good_match", label: STATUS_LABELS.no_good_match },
  { value: "failed", label: STATUS_LABELS.failed },
  { value: "candidates_found", label: STATUS_LABELS.candidates_found },
];

watch(
  () => props.refreshToken,
  () => void load(),
);

onMounted(() => void load());
</script>

<template>
  <div class="auto-hunt">
    <p v-if="!soulseekConfigured" class="notice" role="status">
      Soulseek is not configured. Finish setup in Settings before using auto hunt.
    </p>
    <p v-else-if="loading && snapshot === null" class="muted" role="status">Loading auto hunt…</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <template v-if="snapshot !== null">
      <div class="auto-hunt-head">
        <div>
          <h2 class="auto-hunt-title">Auto hunt</h2>
          <p class="muted auto-hunt-lead">
            While on, matching releases are hunted and download best runs without another click. Turn off to change the
            filter.
          </p>
        </div>
        <button
          type="button"
          class="primary"
          :disabled="saving"
          :aria-pressed="snapshot.enabled"
          @click="toggleEnabled"
        >
          <AppIcon :name="snapshot.enabled ? 'download' : 'refresh'" />
          {{ snapshot.enabled ? "Turn off" : "Turn on" }}
        </button>
      </div>

      <p v-if="snapshot.pausedReason" class="notice tone-attention" role="status">{{ snapshot.pausedReason }}</p>

      <dl class="auto-hunt-counts">
        <div>
          <dt>Need search</dt>
          <dd>{{ snapshot.counts.needSearch.toLocaleString() }}</dd>
        </div>
        <div>
          <dt>Searching</dt>
          <dd>{{ snapshot.counts.searching.toLocaleString() }}</dd>
        </div>
        <div>
          <dt>Need download best</dt>
          <dd>{{ snapshot.counts.needDownload.toLocaleString() }}</dd>
        </div>
      </dl>

      <fieldset class="auto-hunt-filter" :disabled="!editable || saving">
        <legend>Scope</legend>
        <label class="search-field">
          <AppIcon name="search" />
          <input
            v-model="searchText"
            type="search"
            placeholder="Artist, title, label, catalog number"
            aria-label="Filter collection"
            @change="saveFilter"
          />
        </label>
        <label class="sort-field">
          <span class="muted">Status</span>
          <select v-model="statusFilter" aria-label="Status filter" @change="saveFilter">
            <option v-for="option in statusOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
        <p v-if="!editable" class="muted">Turn auto off to edit the filter.</p>
      </fieldset>
    </template>
  </div>
</template>

<style scoped>
.auto-hunt {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  max-width: 40rem;
}

.auto-hunt-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
}

.auto-hunt-title {
  margin: 0 0 0.35rem;
  font-size: 1.25rem;
  font-weight: 600;
}

.auto-hunt-lead {
  margin: 0;
  max-width: 32rem;
}

.auto-hunt-counts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.75rem;
  margin: 0;
}

.auto-hunt-counts div {
  padding: 0.75rem 1rem;
  border-radius: 0.75rem;
  background: var(--surface-raised);
}

.auto-hunt-counts dt {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--text-muted);
}

.auto-hunt-counts dd {
  margin: 0.25rem 0 0;
  font-size: 1.25rem;
  font-weight: 600;
}

.auto-hunt-filter {
  border: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.auto-hunt-filter legend {
  font-weight: 600;
  margin-bottom: 0.25rem;
}
</style>
