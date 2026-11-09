<script setup lang="ts">
/**
 * One search box, one result.
 *
 * Discogs is not a second place to search: it is how the app learns what a name means, so a folder can be judged
 * against a real tracklist instead of against words. It gets no box and no button of its own. It shows up as a line
 * on the result, and as an opt-in list when it named the wrong release.
 *
 * Discogs sells records, not files, and its API has no download endpoint, so the audio always comes from Soulseek.
 */
import { computed, onMounted, ref, watch } from "vue";
import { useDebounceFn } from "@vueuse/core";

import type { ReleaseStatus } from "../../../src/db/schema.ts";
import type { ReleaseDetail } from "../../../src/releases/release-detail.ts";
import type { DiscogsSuggestion, ManualTarget, RecentManualSearch } from "../../../src/search/manual-target.ts";
import {
  isSearchMode,
  SEARCH_MODE,
  SEARCH_MODE_OPTIONS,
  type SearchMode,
} from "../../../src/search/search-mode.ts";
import { fetchRecentManualSearches, fetchReleaseDetail, lookupDiscogs, startManualSearch } from "../api.ts";
import { candidateFileCount, candidateLabel } from "../format.ts";
import { useLiveSubscription } from "../live/use-live.ts";
import AppIcon from "./AppIcon.vue";
import StatusPill from "./StatusPill.vue";

// Same limit as the server. Longer terms are rejected there.
const MAX_QUERY_LENGTH = 200;

const props = defineProps<{
  queueLabel: string;
  // False when Discogs is not configured: the search then runs on the typed words alone.
  discogsConfigured: boolean;
}>();

const emit = defineEmits<{
  review: [releaseId: number];
  started: [];
}>();

const query = ref("");
const trimmed = computed(() => query.value.trim());

// Release (whole folders) or track (one file). Changes what Soulseek is asked for and how answers are grouped.
// Remembered across reloads in localStorage, unlike the facet toggle: which kind of thing you search for is a settled
// preference, not a per-session view. Track mode is the one worth remembering, since it is the deliberate choice.
const MODE_KEY = "discogs_slskd.manual_search_mode";

const readStoredMode = (): SearchMode => {
  if (typeof localStorage === "undefined") return SEARCH_MODE.release;
  const stored = localStorage.getItem(MODE_KEY);
  return isSearchMode(stored) ? stored : SEARCH_MODE.release;
};

const mode = ref<SearchMode>(readStoredMode());

watch(mode, (next) => {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(MODE_KEY, next);
});

const modeOption = computed(
  () => SEARCH_MODE_OPTIONS.find((option) => option.value === mode.value) ?? SEARCH_MODE_OPTIONS[0]!,
);

const isSearching = ref(false);
const errorMessage = ref<string | null>(null);

// What the search ran against, and what Soulseek answered. Both kept live by release events.
const target = ref<ManualTarget | null>(null);
const searchText = ref("");
const batchesAhead = ref(0);
const detail = ref<ReleaseDetail | null>(null);

const status = computed(() => detail.value?.release.status ?? null);
const candidates = computed(() => detail.value?.candidates ?? []);

const loadDetail = async (): Promise<void> => {
  const current = target.value;
  if (current === null) return;
  try {
    detail.value = await fetchReleaseDetail(current.releaseId);
  } catch {
    // Keep what is on screen; the next event or a refresh tries again.
  }
};

// --- "That is not the release I meant": the escape hatch, closed by default. -------------------------

const wrongPickOpen = ref(false);
const alternatives = ref<DiscogsSuggestion[]>([]);
const isLoadingAlternatives = ref(false);

const showAlternatives = async (): Promise<void> => {
  wrongPickOpen.value = !wrongPickOpen.value;
  if (!wrongPickOpen.value) return;
  isLoadingAlternatives.value = true;
  try {
    alternatives.value = (await lookupDiscogs(searchText.value || trimmed.value)).suggestions;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : "Could not ask Discogs.";
  } finally {
    isLoadingAlternatives.value = false;
  }
};

// Searching the release the user picked instead. The words Soulseek is asked for stay what was typed.
const searchAs = (suggestion: DiscogsSuggestion): Promise<void> =>
  run({ discogsReleaseId: suggestion.discogsReleaseId, query: searchText.value });

// --- Earlier manual searches: these rows are outside the collection, so nothing else lists them. -----

const recent = ref<RecentManualSearch[]>([]);

const loadRecent = async (): Promise<void> => {
  try {
    recent.value = (await fetchRecentManualSearches()).searches;
  } catch {
    // Listing earlier searches is a convenience. Searching does not depend on it.
  }
};

const openRecent = (entry: RecentManualSearch): void => {
  target.value = { ...entry };
  searchText.value = entry.searchText;
  batchesAhead.value = 0;
  errorMessage.value = null;
  wrongPickOpen.value = false;
  alternatives.value = [];
  detail.value = null;
  void loadDetail();
};

const reloadSoon = useDebounceFn(loadDetail, 150, { maxWait: 500 });
useLiveSubscription(
  ["release"],
  (change) => {
    if (change.kind === "release" && change.releaseId === target.value?.releaseId) void reloadSoon();
    void loadRecent();
  },
  () => {
    void reloadSoon();
    void loadRecent();
  },
);

onMounted(() => void loadRecent());

// --- The search itself ------------------------------------------------------------------------------

const canSearch = computed(
  () => trimmed.value !== "" && trimmed.value.length <= MAX_QUERY_LENGTH && !isSearching.value,
);

// One search. A release picked from the alternatives wins; otherwise Discogs names the typed words, and if it cannot
// the words are searched as they are. That fallback being fine is the point: nothing is blocked by a Discogs miss.
const run = async (request: { query?: string; discogsReleaseId?: number }): Promise<void> => {
  if (isSearching.value) return;
  isSearching.value = true;
  errorMessage.value = null;
  wrongPickOpen.value = false;
  try {
    const result = await startManualSearch({ ...request, mode: mode.value });
    target.value = result.target;
    searchText.value = result.searchText;
    batchesAhead.value = result.batchesAhead;
    detail.value = null;
    await loadDetail();
    await loadRecent();
    emit("started");
  } catch (error) {
    // A refusal carries the release it was about, so the result card can still name it.
    const refused = (error as { target?: ManualTarget }).target;
    if (refused !== undefined) target.value = refused;
    errorMessage.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    isSearching.value = false;
  }
};

const search = (): Promise<void> => run({ query: trimmed.value });

// One line per status. A Record is exhaustive by type, so a new status cannot be forgotten here.
const STATUS_LINES: Record<ReleaseStatus, string> = {
  not_searched: "Not searched.",
  search_queued: "Waiting for a free search slot.",
  searching: "Asking peers on the network…",
  candidates_found: "Folders found.",
  queued: "Download queued.",
  downloading: "Downloading.",
  downloaded: "Downloaded.",
  no_good_match: "Nothing on Soulseek matched. Peers name their folders their own way: try other words.",
  failed: "The search failed.",
};

const statusLine = computed(() => {
  const current = status.value;
  if (current === null) return "";
  if (current === "candidates_found") {
    const count = candidates.value.length;
    return `${count} ${count === 1 ? "candidate" : "candidates"}, best first.`;
  }
  if (current === "failed") return detail.value?.release.statusMessage ?? STATUS_LINES.failed;
  return STATUS_LINES[current];
});

// "1975 · Kling Klang · 1C 062". What Discogs knows that the typed words do not.
const identityLine = computed(() => {
  const release = detail.value?.release;
  if (release === null || release === undefined) return "";
  return [release.releasedYear === null ? null : String(release.releasedYear), release.label, release.catalogNumber]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");
});
</script>

<template>
  <section class="manual">
    <p class="muted intro">
      Words go to Soulseek exactly as typed. Discogs only names what comes back — it never changes the search.
      Earlier searches stay on this page; they do not appear in Library or in Hunt everything shown.
    </p>
    <!-- Release or track. Part of the query, not a filter: it changes what is asked for and how answers are grouped. -->
    <div class="mode-row">
      <div class="mode-switch" role="radiogroup" aria-label="Search for">
        <button
          v-for="option in SEARCH_MODE_OPTIONS"
          :key="option.value"
          type="button"
          role="radio"
          :aria-checked="mode === option.value"
          :class="{ active: mode === option.value }"
          @click="mode = option.value"
        >
          <AppIcon :name="option.value === SEARCH_MODE.release ? 'library' : 'music'" />
          {{ option.label }}
        </button>
      </div>
      <p class="muted small mode-hint">{{ modeOption.hint }}</p>
    </div>

    <form class="search-bar" @submit.prevent="search">
      <label class="search-field">
        <AppIcon name="search" />
        <input
          v-model="query"
          type="search"
          :maxlength="MAX_QUERY_LENGTH"
          placeholder="Artist, album or track — anything you would type into Soulseek"
          aria-label="What to search Soulseek for"
        />
      </label>
      <button type="submit" class="primary" :disabled="!canSearch">
        <AppIcon name="search" />
        Search
      </button>
    </form>

    <p class="under muted">
      <template v-if="discogsConfigured">
        Searched on Soulseek. Discogs names the release so answers can be judged. Nothing is added to your
        collection.
      </template>
      <template v-else>Searched on Soulseek with your own words. Nothing is added to your collection.</template>
      <span class="queue-note">{{ queueLabel }}</span>
    </p>

    <p v-if="errorMessage" class="error" role="alert">{{ errorMessage }}</p>

    <!-- The one result. Everything about this search lives here. -->
    <article v-if="target !== null" class="result">
      <header class="result-head">
        <img
          v-if="target.coverUrl"
          class="cover"
          :src="target.coverUrl"
          :alt="`Cover of ${target.title}`"
          loading="lazy"
          @error="($event.target as HTMLImageElement).style.display = 'none'"
        />
        <div class="result-main">
          <h2>{{ target.artist }} — {{ target.title }}</h2>
          <p class="muted small">
            <template v-if="identityLine">{{ identityLine }} · </template>
            asked for "{{ searchText }}"
          </p>
          <p class="state">
            <StatusPill v-if="status" :status="status" />
            <span class="muted small">{{ statusLine }}</span>
            <span v-if="batchesAhead > 0" class="muted small">
              · queued behind {{ batchesAhead }} {{ batchesAhead === 1 ? "batch" : "batches" }}
            </span>
          </p>
        </div>
        <button v-if="candidates.length > 0" type="button" class="primary" @click="emit('review', target.releaseId)">
          <AppIcon name="list" />
          Pick a candidate
        </button>
      </header>

      <!-- The top of the ranking, so the answer is on the page. The panel has the rest. -->
      <ol v-if="candidates.length > 0" class="candidates">
        <li v-for="candidate in candidates.slice(0, 3)" :key="candidate.id">
          <span class="rank">#{{ candidate.rank }}</span>
          <span class="candidate-main">
            <strong>{{ candidateLabel(candidate) }}</strong>
            <span class="meta">
              {{ candidate.username }} · {{ candidateFileCount(candidate.fileCount) }} · {{ candidate.tier }} ·
              {{ candidate.hasFreeUploadSlot ? "free slot" : "no free slot" }}
            </span>
          </span>
        </li>
        <li v-if="candidates.length > 3" class="more muted small">
          {{ candidates.length - 3 }} more in the candidate panel.
        </li>
      </ol>

      <footer class="result-foot">
        <!-- Opt-in, and only useful when Discogs named something other than intended. -->
        <button type="button" class="link" :aria-expanded="wrongPickOpen" @click="showAlternatives">
          <AppIcon :name="wrongPickOpen ? 'chevron-left' : 'refresh'" />
          {{ wrongPickOpen ? "Hide other releases" : "Not the release you meant?" }}
        </button>
        <button type="button" class="link" :disabled="isSearching" @click="search">
          <AppIcon name="refresh" />
          Search again
        </button>
      </footer>

      <div v-if="wrongPickOpen" class="alternatives">
        <p v-if="isLoadingAlternatives" class="muted small">Asking Discogs…</p>
        <p v-else-if="alternatives.length === 0" class="muted small">
          Discogs has no other release for those words.
        </p>
        <ul v-else>
          <li v-for="suggestion in alternatives" :key="suggestion.discogsReleaseId">
            <button type="button" class="alternative" :disabled="isSearching" @click="searchAs(suggestion)">
              <span class="alternative-main">
                <strong>{{ suggestion.artist }}</strong> — {{ suggestion.title }}
                <span v-if="suggestion.year !== null || suggestion.label" class="meta">
                  {{
                    [suggestion.year === null ? null : String(suggestion.year), suggestion.label].filter(Boolean).join(" · ")
                  }}
                </span>
              </span>
              <AppIcon name="chevron-right" />
            </button>
          </li>
        </ul>
      </div>
    </article>

    <!-- Nothing searched yet: give the box a purpose, and nothing more. -->
    <p v-else-if="!isSearching" class="empty muted">
      Type anything you would type into Soulseek. An album, one track, or half a name.
    </p>
    <p v-if="isSearching && target === null" class="empty muted">Searching…</p>

    <!-- Earlier manual searches are outside the collection, so no other page lists them. -->
    <section v-if="recent.length > 0" class="recent">
      <h2>Earlier manual searches</h2>
      <p class="muted small">Not in your collection, so they appear nowhere else in the app.</p>
      <ul class="matches">
        <li v-for="entry in recent" :key="entry.releaseId">
          <button type="button" class="match" @click="openRecent(entry)">
            <span class="thumb-cell">
              <img
                v-if="entry.coverUrl"
                class="thumb"
                :src="entry.coverUrl"
                alt=""
                loading="lazy"
                @error="($event.target as HTMLImageElement).style.visibility = 'hidden'"
              />
            </span>
            <span class="match-main">
              <strong>{{ entry.artist }}</strong> — {{ entry.title }}
              <span class="meta">
                "{{ entry.searchText }}" · {{ entry.candidateCount }}
                {{ entry.candidateCount === 1 ? "candidate" : "candidates" }}
              </span>
            </span>
            <StatusPill :status="entry.status" />
          </button>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped>
.search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.search-field {
  flex: 1;
  min-width: 0;
  position: relative;
  display: flex;
  align-items: center;
  color: var(--muted);
}
.search-field svg {
  position: absolute;
  left: 12px;
  pointer-events: none;
}
.search-field input {
  flex: 1;
  min-width: 0;
  padding: 10px 12px 10px 36px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  font-size: 15px;
  background: var(--surface);
  color: var(--text);
}
.search-bar button {
  padding: 9px 16px;
  font-size: 14px;
}
.under {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  margin: 8px 2px 0;
  font-size: 12px;
}
.queue-note {
  flex-shrink: 0;
}
.empty {
  margin: 24px 2px 0;
}

/* The result: one card, everything about this search. */
.result {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  padding: 14px;
  margin-top: 14px;
}
.result-head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.cover {
  flex: 0 0 64px;
  width: 64px;
  height: 64px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--hover);
}
.result-main {
  flex: 1;
  min-width: 0;
}
.result-main h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 6px 0 0;
}
.result-head > button {
  flex-shrink: 0;
}

/* The top of the ranking, in the same order the panel and "download best" use. */
.candidates {
  list-style: none;
  padding: 0;
  margin: 12px 0 0;
  border-top: 1px solid var(--border);
}
.candidates li {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 7px 2px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}
.candidates li.more {
  grid-template-columns: 1fr;
  border-bottom: none;
  padding-top: 6px;
}
.rank {
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  text-align: center;
  border-radius: 999px;
  background: #f2f3f5;
  color: var(--muted);
}
.candidate-main {
  min-width: 0;
  overflow: hidden;
}
.candidate-main strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.candidate-main .meta {
  display: block;
  color: var(--muted);
  font-size: 12px;
}

.result-foot {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 10px;
}
.alternatives {
  margin-top: 8px;
  border-top: 1px dashed var(--border);
  padding-top: 6px;
}
.alternatives ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
.alternative {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 6px 4px;
  border: none;
  border-radius: 0;
  background: none;
  text-align: left;
  font-size: 13px;
}
.alternative:hover {
  background: var(--hover);
  border-color: transparent;
}
.alternative-main {
  min-width: 0;
  overflow: hidden;
}
.alternative-main .meta {
  display: block;
  color: var(--muted);
  font-size: 12px;
}

.recent {
  margin-top: 24px;
}
.recent h2 {
  margin: 0 0 2px;
  font-size: 14px;
  font-weight: 600;
}
.matches {
  list-style: none;
  padding: 0;
  margin: 8px 0 0;
  border-top: 1px solid var(--border);
}
.matches li {
  border-bottom: 1px solid var(--border);
}
.match {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 4px;
  border: none;
  border-radius: 0;
  background: none;
  text-align: left;
  font-size: 14px;
}
.match:hover {
  background: var(--hover);
  border-color: transparent;
}
.thumb-cell {
  display: block;
  width: 40px;
  height: 40px;
}
.thumb {
  display: block;
  width: 40px;
  height: 40px;
  object-fit: cover;
  border-radius: 3px;
  border: 1px solid var(--border);
  background: var(--hover);
}
.match-main {
  min-width: 0;
  overflow: hidden;
}
.match-main .meta {
  display: block;
  color: var(--muted);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.small {
  font-size: 12px;
}

/* Release / track. A two-button switch above the box: it belongs to the query, not to the results. */
.mode-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.mode-switch {
  display: inline-flex;
  border: 1px solid var(--border-strong);
  border-radius: 7px;
  overflow: hidden;
  background: var(--surface);
}
.mode-switch button {
  border: none;
  border-radius: 0;
  padding: 5px 14px;
  font-size: 13px;
  color: var(--muted);
  background: none;
}
.mode-switch button + button {
  border-left: 1px solid var(--border-strong);
}
.mode-switch button.active {
  background: var(--accent-bg);
  color: var(--accent-text);
  font-weight: 600;
}
.mode-hint {
  margin: 0;
}
</style>