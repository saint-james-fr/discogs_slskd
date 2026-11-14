<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useDebounceFn } from "@vueuse/core";

import { RELEASE_STATUS, type ReleaseStatus } from "../../../src/db/schema.ts";
import type { AutoHuntPhase } from "../../../src/auto-hunt/orchestrator.ts";
import { type AutoHuntSnapshot, fetchAutoHunt, patchAutoHunt } from "../api.ts";
import { errorMessageFor } from "../format.ts";
import { STATUS_LABELS } from "../status-labels.ts";
import {
  applySelectionFilterToFields,
  AUTO_HUNT_NEED_SEARCH,
  buildBatchFilterFromFields,
  FACET_DECADE_OPTIONS,
  FACET_LETTER_OPTIONS,
  type AutoHuntStatusTab,
  useSelectionFilterFacets,
} from "../use-selection-filter-facets.ts";
import type { PageSummaryItem } from "./PageSummaryStrip.vue";
import AppIcon from "./AppIcon.vue";
import PageSummaryStrip from "./PageSummaryStrip.vue";

const props = defineProps<{
  refreshToken: number;
}>();

const emit = defineEmits<{
  phaseChange: [phase: AutoHuntPhase];
}>();

const soulseekConfigured = ref(true);

const snapshot = ref<AutoHuntSnapshot | null>(null);
const loading = ref(true);
const saving = ref(false);
const error = ref<string | null>(null);

const searchText = ref("");
const statusFilter = ref<AutoHuntStatusTab>(AUTO_HUNT_NEED_SEARCH);
const decadeFilter = ref<(typeof FACET_DECADE_OPTIONS)[number][]>([]);
const genreFilter = ref<string[]>([]);
const styleFilter = ref<string[]>([]);
const letterFilter = ref("all");

const fields = { searchText, statusFilter, decadeFilter, genreFilter, styleFilter, letterFilter };

const {
  loadFacetCounts,
  hasActiveFacet,
  isFacetsOpen,
  scopedTotal,
  visibleDecades,
  visibleGenres,
  visibleStyles,
  filterSummary,
  toggleDecade,
  toggleTag,
  pickLetter,
  clearFacets,
} = useSelectionFilterFacets(fields);

const editable = computed(() => snapshot.value !== null && !snapshot.value.enabled);

const pipelineSummary = computed((): PageSummaryItem[] => {
  if (snapshot.value === null) return [];
  const { needSearch, searching, needDownload } = snapshot.value.counts;
  return [
    { label: "To hunt", value: needSearch, icon: "search", tone: "waiting" },
    { label: "Searching now", value: searching, icon: "clock", tone: "active" },
    { label: "Download best", value: needDownload, icon: "list", tone: "candidates" },
  ];
});

const PHASE_PILL: Record<AutoHuntPhase, { label: string; tone: string }> = {
  off: { label: "Auto off", tone: "tone-waiting" },
  running: { label: "Auto on", tone: "tone-done" },
  paused: { label: "Paused", tone: "tone-attention" },
  done: { label: "Done", tone: "tone-done" },
};

const actionLead = computed(() => {
  if (snapshot.value === null) return "";
  const { needSearch, needDownload } = snapshot.value.counts;
  const scope = scopedTotal.value.toLocaleString();
  const hunt = needSearch.toLocaleString();
  const download = needDownload.toLocaleString();
  if (snapshot.value.phase === "done") {
    return needDownload > 0
      ? `Done — nothing left to hunt in this scope. ${download} found releases still need your call (below your floor or sources disagree) in Needs you. Widen the scope or turn auto off.`
      : `Done — nothing left to hunt in this scope (${scope} in scope). Widen the scope or turn auto off.`;
  }
  if (snapshot.value.enabled) {
    return `Auto is on for ${scope} releases in this scope — ${hunt} queued to hunt, ${download} waiting for download best.`;
  }
  return `Turn on to hunt ${hunt} and download best for ${download} releases (${scope} match this filter).`;
});

const load = async (): Promise<void> => {
  loading.value = true;
  try {
    const data = await fetchAutoHunt();
    snapshot.value = data;
    applySelectionFilterToFields(data.filter, fields);
    scopedTotal.value = data.scopeTotal;
    const facetActive =
      (data.filter.decades?.length ?? 0) > 0 ||
      (data.filter.genres?.length ?? 0) > 0 ||
      (data.filter.styles?.length ?? 0) > 0 ||
      (data.filter.letter !== undefined && data.filter.letter !== "all");
    if (facetActive) isFacetsOpen.value = true;
    emit("phaseChange", data.phase);
    soulseekConfigured.value = true;
    error.value = null;
    loading.value = false;
    if (isFacetsOpen.value) void loadFacetCounts();
  } catch (cause) {
    const message = errorMessageFor(cause);
    if (message.toLowerCase().includes("soulseek")) {
      soulseekConfigured.value = false;
      snapshot.value = null;
    }
    error.value = message;
    loading.value = false;
  }
};

const saveFilter = async (): Promise<void> => {
  if (!editable.value) return;
  saving.value = true;
  try {
    snapshot.value = await patchAutoHunt({ filter: buildBatchFilterFromFields(fields) });
    scopedTotal.value = snapshot.value.scopeTotal;
    error.value = null;
    await loadFacetCounts();
  } catch (cause) {
    error.value = errorMessageFor(cause);
  } finally {
    saving.value = false;
  }
};

const debouncedSave = useDebounceFn(() => void saveFilter(), 250);

const toggleWantlist = async (): Promise<void> => {
  if (snapshot.value === null) return;
  saving.value = true;
  try {
    // Allowed while running: the toggle is a scope, and the next top-up reads it (R25). The response's scopeTotal
    // and counts already reflect it, so nothing else has to be reloaded.
    snapshot.value = await patchAutoHunt({ includeWantlist: !snapshot.value.includeWantlist });
    scopedTotal.value = snapshot.value.scopeTotal;
    emit("phaseChange", snapshot.value.phase);
    error.value = null;
  } catch (cause) {
    error.value = errorMessageFor(cause);
  } finally {
    saving.value = false;
  }
};

const toggleEnabled = async (): Promise<void> => {  if (snapshot.value === null) return;
  saving.value = true;
  try {
    if (!snapshot.value.enabled) {
      snapshot.value = await patchAutoHunt({ filter: buildBatchFilterFromFields(fields) });
    }
    snapshot.value = await patchAutoHunt({ enabled: !snapshot.value.enabled });
    emit("phaseChange", snapshot.value.phase);
    error.value = null;
    await loadFacetCounts();
  } catch (cause) {
    error.value = errorMessageFor(cause);
  } finally {
    saving.value = false;
  }
};

const onToggleDecade = (decade: (typeof FACET_DECADE_OPTIONS)[number]): void => {
  toggleDecade(decade);
  void saveFilter();
};

const onToggleTag = (facet: "genre" | "style", value: string): void => {
  toggleTag(facet, value);
  void saveFilter();
};

const onPickLetter = (letter: string): void => {
  pickLetter(letter);
  void saveFilter();
};

const onClearFacets = (): void => {
  clearFacets();
  void saveFilter();
};

const statusOptions: { value: AutoHuntStatusTab; label: string }[] = [
  { value: AUTO_HUNT_NEED_SEARCH, label: "Need search" },
  { value: RELEASE_STATUS.not_searched, label: STATUS_LABELS.not_searched },
  { value: RELEASE_STATUS.no_good_match, label: STATUS_LABELS.no_good_match },
  { value: RELEASE_STATUS.failed, label: STATUS_LABELS.failed },
  { value: RELEASE_STATUS.candidates_found, label: STATUS_LABELS.candidates_found },
];

watch(
  () => props.refreshToken,
  () => void load(),
);

watch(searchText, () => {
  if (editable.value) debouncedSave();
});

watch(isFacetsOpen, (open) => {
  if (open) void loadFacetCounts();
});

onMounted(() => void load());
</script>

<template>
  <section class="auto-hunt page-surface">
    <p v-if="!soulseekConfigured" class="notice" role="status">
      Soulseek is not configured. Finish setup in Settings before using auto hunt.
    </p>
    <p v-else-if="loading && snapshot === null" class="muted" role="status">Loading auto hunt…</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <template v-if="snapshot !== null">
      <p class="muted auto-hunt-intro">
        Narrow what auto hunts the same way as the library, then start it from the card below. Auto works the
        collection by default; "Include wantlist" also reaches your Discogs wantlist.
      </p>

      <fieldset class="auto-scope" :disabled="!editable || saving">
        <legend class="sr-only">Scope</legend>

        <div class="library-toolbar">
          <label class="search-field">
            <AppIcon name="search" />
            <input
              v-model="searchText"
              type="search"
              placeholder="Artist, title, label, catalog number"
              aria-label="Filter collection"
            />
          </label>
          <nav class="status-seg" aria-label="Status">
            <button
              v-for="option in statusOptions"
              :key="option.value"
              type="button"
              :aria-pressed="statusFilter === option.value"
              @click="
                statusFilter = option.value;
                saveFilter();
              "
            >
              {{ option.label }}
            </button>
          </nav>
        </div>

        <p v-if="!editable" class="scope-locked muted" role="status">
          <AppIcon name="sliders" />
          Scope is locked while auto is on. Turn it off to change filters.
        </p>

        <div v-if="editable && (isFacetsOpen || hasActiveFacet)" class="facets-panel">
          <div class="facet-row">
            <span id="auto-filter-decade" class="facet-eyebrow">Decade</span>
            <nav class="chips" aria-labelledby="auto-filter-decade">
              <button
                v-for="option in visibleDecades"
                :key="String(option.value)"
                type="button"
                :class="{ active: option.active }"
                :aria-pressed="option.active"
                @click="onToggleDecade(option.value)"
              >
                {{ option.label }} <span class="count">{{ option.count }}</span>
              </button>
            </nav>
          </div>
          <div v-if="visibleGenres.length > 0" class="facet-row">
            <span id="auto-filter-genre" class="facet-eyebrow">Genre</span>
            <nav class="chips" aria-labelledby="auto-filter-genre">
              <button
                v-for="option in visibleGenres"
                :key="option.value"
                type="button"
                :class="{ active: option.active }"
                :aria-pressed="option.active"
                @click="onToggleTag('genre', option.value)"
              >
                {{ option.value }} <span class="count">{{ option.count }}</span>
              </button>
            </nav>
          </div>
          <div v-if="visibleStyles.length > 0" class="facet-row">
            <span id="auto-filter-style" class="facet-eyebrow">Style</span>
            <nav class="chips" aria-labelledby="auto-filter-style">
              <button
                v-for="option in visibleStyles"
                :key="option.value"
                type="button"
                :class="{ active: option.active }"
                :aria-pressed="option.active"
                @click="onToggleTag('style', option.value)"
              >
                {{ option.value }} <span class="count">{{ option.count }}</span>
              </button>
            </nav>
          </div>
          <div class="facet-row">
            <span id="auto-filter-letter" class="facet-eyebrow">Artist index</span>
            <nav class="chips letters" aria-labelledby="auto-filter-letter">
              <button
                type="button"
                :class="{ active: letterFilter === 'all' }"
                :aria-pressed="letterFilter === 'all'"
                @click="onPickLetter('all')"
              >
                All
              </button>
              <button
                v-for="letter in FACET_LETTER_OPTIONS"
                :key="letter"
                type="button"
                :class="{ active: letterFilter === letter }"
                :aria-pressed="letterFilter === letter"
                @click="onPickLetter(letter)"
              >
                {{ letter }}
              </button>
            </nav>
          </div>
          <div class="facet-foot">
            <span class="muted">{{ filterSummary }}</span>
            <button v-if="hasActiveFacet" type="button" class="compact" @click="onClearFacets">Clear filters</button>
            <span class="grow"></span>
            <button type="button" class="compact" @click="isFacetsOpen = false">Hide filters</button>
          </div>
        </div>
        <div v-else-if="editable" class="facet-foot library-toolbar">
          <span class="muted">{{ filterSummary }}</span>
          <span class="grow"></span>
          <button type="button" class="compact" @click="isFacetsOpen = true">
            <AppIcon name="sliders" />
            Show filters
          </button>
        </div>
      </fieldset>

      <article class="auto-hunt-card" :class="{ 'is-on': snapshot.enabled }">
        <header class="auto-hunt-card-head">
          <span class="pill" :class="PHASE_PILL[snapshot.phase].tone">
            {{ PHASE_PILL[snapshot.phase].label }}
          </span>
          <span v-if="snapshot.counts.pathsBlocking" class="pill tone-attention">Folders offline</span>
          <span v-if="snapshot.counts.diskBlocking" class="pill tone-attention">Disk guard</span>
        </header>

        <PageSummaryStrip :items="pipelineSummary" />

        <p class="auto-hunt-card-lead">{{ actionLead }}</p>
        <p v-if="snapshot.pausedReason" class="notice tone-attention" role="status">{{ snapshot.pausedReason }}</p>

        <div class="auto-hunt-card-actions">
          <button
            type="button"
            class="primary auto-hunt-toggle"
            :disabled="saving"
            :aria-pressed="snapshot.enabled"
            @click="toggleEnabled"
          >
            <AppIcon :name="snapshot.enabled ? 'x-circle' : 'refresh'" />
            {{ snapshot.enabled ? "Turn auto hunt off" : "Turn auto hunt on" }}
          </button>
          <!-- A scope, not a filter: it widens what auto may touch, so it is stated next to the switch that starts
               it rather than buried in the facets, and it stays editable while auto is running. -->
          <label class="auto-hunt-scope-toggle">
            <input
              type="checkbox"
              :checked="snapshot.includeWantlist"
              :disabled="saving"
              @change="toggleWantlist"
            />
            <span>
              <strong>Include wantlist</strong>
              <small>
                {{
                  snapshot.includeWantlist
                    ? "Auto also hunts records on your Discogs wantlist."
                    : "Auto only hunts records in your collection."
                }}
              </small>
            </span>
          </label>
        </div>
      </article>
    </template>
  </section>
</template>

<style scoped>
.auto-hunt {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.auto-hunt-intro {
  margin: 0 0 4px;
  max-width: 40rem;
}

.auto-scope {
  border: none;
  margin: 0;
  padding: 0;
  min-inline-size: 0;
}

.scope-locked {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 8px;
  font-size: var(--control-font);
}

.auto-hunt-card {
  margin-top: 8px;
  padding: 16px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--panel-2) 88%, var(--bg));
  box-shadow: var(--shadow-sm);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.auto-hunt-card.is-on {
  border-color: color-mix(in srgb, var(--success) 40%, var(--hairline-strong));
}

.auto-hunt-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.auto-hunt-card-lead {
  margin: 0;
  font-size: var(--type-body);
  line-height: 1.45;
  color: var(--fg);
}

.auto-hunt-card-actions {
  padding-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.auto-hunt-scope-toggle {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: var(--control-font);
  cursor: pointer;
}

.auto-hunt-scope-toggle input {
  margin-top: 2px;
}

.auto-hunt-scope-toggle small {
  display: block;
  color: var(--fg-muted);
  font-size: var(--type-caption, 0.8125rem);
}

.auto-hunt-toggle {
  width: 100%;
  justify-content: center;
  min-height: 36px;
  font-size: var(--type-body);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
