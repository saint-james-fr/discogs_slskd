/**
 * Two panels, each with its own search box. They are deliberately independent:
 *
 *   Discogs  — a catalogue. You type a name, it finds the release, and it tells you what is on it.
 *   Soulseek — the files. You type words, it searches peers, and its candidates are ranked like everywhere else.
 *
 * Discogs has no download API: it sells records. So "get it from Discogs" is a link to its page (where the
 * marketplace lives), and the audio always comes from Soulseek. Picking a release on the left does not search on the
 * right by itself; it prefills the right panel's words so the two stay legible as separate searches.
 */
import { computed, onMounted, ref, watch } from "vue";
import { useDebounceFn } from "@vueuse/core";

import type { ReleaseDetail } from "../../../src/releases/release-detail.ts";
import type { ReleaseStatus } from "../../../src/db/schema.ts";
import type {
  DiscogsReleaseDetail,
  DiscogsSuggestion,
  ManualTarget,
  RecentManualSearch,
} from "../../../src/search/manual-target.ts";
import {
  fetchDiscogsRelease,
  fetchRecentManualSearches,
  fetchReleaseDetail,
  lookupDiscogs,
  startManualSearch,
} from "../api.ts";
import { useLiveSubscription } from "../live/use-live.ts";
import AppIcon from "./AppIcon.vue";
import DiscogsTracklist from "./DiscogsTracklist.vue";
import StatusPill from "./StatusPill.vue";

// Same limit as the server. Longer terms are rejected there.
const MAX_QUERY_LENGTH = 200;

const props = defineProps<{
  queueLabel: string;
  discogsConfigured: boolean;
}>();

const emit = defineEmits<{
  review: [releaseId: number];
  started: [];
}>();

// --- Discogs panel ---------------------------------------------------------------------------------

const discogsQuery = ref("");
const suggestions = ref<DiscogsSuggestion[]>([]);
const isLookingUp = ref(false);
const lookupError = ref<string | null>(null);
// True once a lookup answered the current text, so "no match" is not flashed while typing.
const hasLookedUp = ref(false);

const picked = ref<DiscogsReleaseDetail | null>(null);
const isPicking = ref(false);
const pickError = ref<string | null>(null);

const trimmedDiscogs = computed(() => discogsQuery.value.trim());

const runLookup = async (): Promise<void> => {
  const text = trimmedDiscogs.value;
  if (text === "" || !props.discogsConfigured) {
    suggestions.value = [];
    hasLookedUp.value = false;
    return;
  }
  isLookingUp.value = true;
  lookupError.value = null;
  try {
    const result = await lookupDiscogs(text);
    // A slower answer for older text must not replace the newer one.
    if (trimmedDiscogs.value !== text) return;
    suggestions.value = result.suggestions;
    hasLookedUp.value = true;
  } catch (error) {
    lookupError.value = error instanceof Error ? error.message : "Discogs lookup failed.";
  } finally {
    isLookingUp.value = false;
  }
};

const lookupSoon = useDebounceFn(runLookup, 500);

watch(trimmedDiscogs, () => {
  hasLookedUp.value = false;
  lookupError.value = null;
  void lookupSoon();
});

const pick = async (discogsReleaseId: number): Promise<void> => {
  if (isPicking.value) return;
  isPicking.value = true;
  pickError.value = null;
  try {
    picked.value = await fetchDiscogsRelease(discogsReleaseId);
    suggestions.value = [];
    // The right panel's words follow the release, so searching it is one edit away rather than a jump.
    soulseekQuery.value = `${picked.value.artist} ${picked.value.title}`;
  } catch (error) {
    pickError.value = error instanceof Error ? error.message : "Could not read that release on Discogs.";
  } finally {
    isPicking.value = false;
  }
};

const clearPick = (): void => {
  picked.value = null;
  pickError.value = null;
};

const pickMeta = computed(() => {
  const release = picked.value;
  if (release === null) return "";
  return [release.year === null ? null : String(release.year), release.label, release.format]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");
});

const pickTags = computed(() => {
  const release = picked.value;
  return release === null ? [] : [...release.genres, ...release.styles];
});

// --- Soulseek panel --------------------------------------------------------------------------------

const soulseekQuery = ref("");
const trimmedSoulseek = computed(() => soulseekQuery.value.trim());

const isStarting = ref(false);
const startError = ref<string | null>(null);
const searchedTarget = ref<ManualTarget | null>(null);
const searchedText = ref("");
const batchesAhead = ref(0);

// Kept live by release events, so the panel follows queued → searching → candidates found without a reload.
const detail = ref<ReleaseDetail | null>(null);
const detailLoading = ref(false);
const detailStatus = computed(() => detail.value?.release.status ?? null);
const candidates = computed(() => detail.value?.candidates ?? []);

const loadDetail = async (): Promise<void> => {
  const target = searchedTarget.value;
  if (target === null) return;
  detailLoading.value = true;
  try {
    detail.value = await fetchReleaseDetail(target.releaseId);
  } catch {
    // Keep what is on screen; the next event or a refresh tries again.
  } finally {
    detailLoading.value = false;
  }
};

const reloadSoon = useDebounceFn(loadDetail, 150, { maxWait: 500 });

const canSearch = computed(
  () => trimmedSoulseek.value !== "" && trimmedSoulseek.value.length <= MAX_QUERY_LENGTH && !isStarting.value,
);

// The Soulseek search. It never adds a release to the collection: a record it does not hold gets a tracking row.
// When a Discogs release is open, the search is stored against that release, so its candidates are measured against
// its real tracklist. Otherwise Discogs names the typed words first.
const search = async (): Promise<void> => {
  if (!canSearch.value) return;
  isStarting.value = true;
  startError.value = null;
  try {
    const release = picked.value;
    const result = await startManualSearch({
      query: trimmedSoulseek.value,
      ...(release === null ? {} : { discogsReleaseId: release.discogsReleaseId }),
    });
    searchedTarget.value = result.target;
    searchedText.value = result.searchText;
    batchesAhead.value = result.batchesAhead;
    detail.value = null;
    await loadDetail();
    await loadRecent();
    emit("started");
  } catch (error) {
    const target = (error as { target?: ManualTarget }).target;
    if (target !== undefined) searchedTarget.value = target;
    startError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    isStarting.value = false;
  }
};

// --- Earlier manual searches: the only place these rows can be found again ---------------------------

const recent = ref<RecentManualSearch[]>([]);

const loadRecent = async (): Promise<void> => {
  try {
    recent.value = (await fetchRecentManualSearches()).searches;
  } catch {
    // Listing earlier searches is a convenience. Searching does not depend on it.
  }
};

const openRecent = (entry: RecentManualSearch): void => {
  searchedTarget.value = { ...entry };
  searchedText.value = entry.searchText;
  batchesAhead.value = 0;
  startError.value = null;
  detail.value = null;
  void loadDetail();
};

useLiveSubscription(
  ["release"],
  (change) => {
    if (change.kind === "release" && change.releaseId === searchedTarget.value?.releaseId) void reloadSoon();
    void loadRecent();
  },
  () => {
    void reloadSoon();
    void loadRecent();
  },
);

onMounted(() => void loadRecent());

// One line under the pill, per status. A Record is exhaustive by type, so a new status cannot be forgotten here.
const STATUS_LINES: Record<ReleaseStatus, string> = {
  not_searched: "Not searched.",
  search_queued: "Waiting for a free search slot.",
  searching: "Asking peers on the network.",
  candidates_found: "Folders found on Soulseek.",
  queued: "Download queued.",
  downloading: "Downloading.",
  downloaded: "Downloaded.",
  no_good_match: "Nothing on Soulseek passed matching. Try other words.",
  failed: "The search failed.",
};

const statusLine = computed(() => {
  const status = detailStatus.value;
  if (status === null) return "";
  // A found release is described with its count, which the generic line cannot say.
  if (status === "candidates_found") {
    const count = candidates.value.length;
    return `${count} ${count === 1 ? "candidate" : "candidates"} on Soulseek.`;
  }
  if (status === "failed") return detail.value?.release.statusMessage ?? STATUS_LINES.failed;
  return STATUS_LINES[status];
});
</script>

<template>
  <section class="manual">
    <div class="columns">
      <!-- DISCORGS: the catalogue side. Finds and describes the release; sells records, not files. -->
      <section class="column" aria-labelledby="discogs-heading">
        <header class="column-head">
          <h2 id="discogs-heading">Discogs</h2>
          <button v-if="picked !== null" type="button" class="link" @click="clearPick">
            <AppIcon name="chevron-left" />
            New search
          </button>
        </header>

        <form v-if="picked === null" class="panel-search" @submit.prevent="runLookup">
          <label class="search-field">
            <AppIcon name="search" />
            <input
              v-model="discogsQuery"
              type="search"
              :maxlength="MAX_QUERY_LENGTH"
              placeholder="Artist, album or track"
              aria-label="Find a release on Discogs"
            />
          </label>
          <button type="submit" class="primary" :disabled="trimmedDiscogs === '' || isLookingUp">
            <AppIcon name="search" />
            Find
          </button>
        </form>

        <p v-if="!discogsConfigured" class="muted">
          Discogs is not configured, so this panel is off. The Soulseek panel still works with your own words.
        </p>
        <p v-if="lookupError" class="error" role="alert">{{ lookupError }}</p>
        <p v-if="pickError" class="error" role="alert">{{ pickError }}</p>

        <!-- The release: what it is, what is on it, and the two things you can do with it. -->
        <article v-if="picked !== null" class="picked">
          <div class="picked-head">
            <img
              v-if="picked.coverUrl"
              class="cover"
              :src="picked.coverUrl"
              :alt="`Cover of ${picked.title}`"
              loading="lazy"
              @error="($event.target as HTMLImageElement).style.display = 'none'"
            />
            <div class="picked-main">
              <h3>{{ picked.artist }} — {{ picked.title }}</h3>
              <p v-if="pickMeta" class="muted small">{{ pickMeta }}</p>
              <p v-if="picked.catalogNumber" class="muted small">Catalog {{ picked.catalogNumber }}</p>
              <p v-if="picked.isInCollection" class="muted small">This record is already in your collection.</p>
            </div>
          </div>

          <p v-if="pickTags.length > 0" class="tags">
            <span v-for="tag in pickTags" :key="tag" class="tag-line">{{ tag }}</span>
          </p>

          <DiscogsTracklist :tracklist="picked.tracklist" />

          <div class="picked-actions">
            <a class="discogs-link" :href="picked.pageUrl" target="_blank" rel="noopener noreferrer">
              <AppIcon name="link" />
              Buy the record on Discogs
            </a>
          </div>
          <p class="muted small">
            Discogs has no download API, so the audio comes from Soulseek. Use the panel on the right, with these
            words already filled in.
          </p>
        </article>

        <!-- Matches for what was typed in this panel's own box. -->
        <template v-else>
          <p v-if="isLookingUp && suggestions.length === 0" class="muted">Asking Discogs…</p>
          <p v-else-if="hasLookedUp && suggestions.length === 0" class="muted">
            Discogs has no match for that. The Soulseek panel below works with any words.
          </p>
          <p v-else-if="trimmedDiscogs === ''" class="muted">
            Type a name above to see what Discogs calls it, and what is on it.
          </p>

          <ul v-if="suggestions.length > 0" class="matches">
            <li v-for="suggestion in suggestions" :key="suggestion.discogsReleaseId">
              <button type="button" class="match" :disabled="isPicking" @click="pick(suggestion.discogsReleaseId)">
                <span class="thumb-cell">
                  <img
                    v-if="suggestion.thumbUrl"
                    class="thumb"
                    :src="suggestion.thumbUrl"
                    alt=""
                    loading="lazy"
                    @error="($event.target as HTMLImageElement).style.visibility = 'hidden'"
                  />
                </span>
                <span class="match-main">
                  <strong>{{ suggestion.artist }}</strong> — {{ suggestion.title }}
                  <span v-if="suggestion.year !== null || suggestion.label" class="meta">
                    {{
                      [suggestion.year === null ? null : String(suggestion.year), suggestion.label, suggestion.format]
                        .filter(Boolean)
                        .join(" · ")
                    }}
                  </span>
                </span>
              </button>
            </li>
          </ul>
        </template>
      </section>

      <!-- SOULSEEK: the files. Its own box, its own search button, its own results. -->
      <section class="column" aria-labelledby="soulseek-heading">
        <header class="column-head">
          <h2 id="soulseek-heading">Soulseek</h2>
          <span class="muted small">{{ queueLabel }}</span>
        </header>

        <form class="panel-search" @submit.prevent="search">
          <label class="search-field">
            <AppIcon name="search" />
            <input
              v-model="soulseekQuery"
              type="search"
              :maxlength="MAX_QUERY_LENGTH"
              placeholder="Words to search peers for"
              aria-label="Words to search Soulseek for"
            />
          </label>
          <button type="submit" class="primary" :disabled="!canSearch">
            <AppIcon name="search" />
            Search
          </button>
        </form>

        <p v-if="picked !== null" class="muted small">
          Filled from the Discogs release on the left. Editing it only changes what Soulseek is asked for; the
          candidates still belong to that release, so a folder missing a track is flagged.
        </p>

        <p v-if="startError" class="error" role="alert">{{ startError }}</p>

        <article v-if="searchedTarget !== null" class="tracked">
          <p class="tracked-title">
            <strong>{{ searchedTarget.artist }}</strong> — {{ searchedTarget.title }}
            <span class="tag">
              {{ searchedTarget.isInCollection ? "In your collection" : "Not in your collection" }}
            </span>
          </p>
          <p class="muted small">
            Searched for "{{ searchedText }}"
            <template v-if="batchesAhead > 0">
              · queued behind {{ batchesAhead }} {{ batchesAhead === 1 ? "batch" : "batches" }}
            </template>
          </p>
          <p class="state">
            <StatusPill v-if="detailStatus" :status="detailStatus" />
            <span class="muted small">{{ statusLine }}</span>
          </p>

          <div v-if="detailStatus === 'no_good_match' || detailStatus === 'failed'" class="retry">
            <p class="muted small">
              Peers name their folders in their own way. A different set of words is sometimes all it takes.
            </p>
          </div>

          <div v-if="candidates.length > 0" class="candidates">
            <div class="candidates-head">
              <p class="muted small">
                Ranked as everywhere else: quality, size check, completeness, then speed and queue.
              </p>
              <button
                type="button"
                class="primary"
                :disabled="isStarting"
                @click="emit('review', searchedTarget.releaseId)"
              >
                <AppIcon name="list" />
                Open candidates
              </button>
            </div>
            <ol class="candidate-list">
              <li v-for="candidate in candidates.slice(0, 5)" :key="candidate.id">
                <span class="rank">#{{ candidate.rank }}</span>
                <span class="candidate-main">
                  <strong>{{ candidate.folderName }}</strong>
                  <span class="meta">
                    {{ candidate.username }} · {{ candidate.fileCount }} files · {{ candidate.tier }} ·
                    {{ candidate.hasFreeUploadSlot ? "free slot" : "no free slot" }}
                  </span>
                </span>
              </li>
            </ol>
            <p v-if="candidates.length > 5" class="muted small">
              {{ candidates.length - 5 }} more, in the candidate panel.
            </p>
          </div>
        </article>

        <p v-else class="muted">Nothing searched yet in this panel.</p>

        <!-- Every manual search outside the collection. Its candidates are reachable nowhere else. -->
        <section v-if="recent.length > 0" class="recent">
          <h3>Earlier manual searches</h3>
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
    </div>

    <p class="muted small footer-note">
      Nothing here is added to your collection. A record you do not own is searched on its own; only a Discogs sync
      that finds it in your real collection makes it a library row.
    </p>
  </section>
</template>

<style scoped>
/* Two panels, the catalogue on the left and the files on the right. They stack on a narrow window rather than
   squeezing the candidate list into a strip. */
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
@media (max-width: 900px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
.column {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  padding: 12px;
  min-width: 0;
}
.column-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
}
.column-head h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

/* Each panel owns its box and its own button, so it is never ambiguous which search a click runs. */
.panel-search {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0;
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
  left: 10px;
  pointer-events: none;
}
.search-field input {
  flex: 1;
  min-width: 0;
  padding: 6px 10px 6px 32px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 14px;
  background: var(--surface);
  color: var(--text);
}

.picked-head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  margin-top: 10px;
}
.cover {
  flex: 0 0 84px;
  width: 84px;
  height: 84px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--hover);
}
.picked-main {
  min-width: 0;
}
.picked-main h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 8px 0 0;
}
.tag-line {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 500;
}
.picked-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 12px 0 6px;
}
.discogs-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--link);
  font-size: 13px;
  text-decoration: none;
}
.discogs-link:hover {
  text-decoration: underline;
}

/* Match lists: the same row shape as the Collection, so a release reads the same wherever it appears. */
.matches,
.candidate-list {
  list-style: none;
  padding: 0;
  margin: 8px 0 0;
  border-top: 1px solid var(--border);
}
.matches li,
.candidate-list li {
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

.candidate-list li {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  padding: 6px 4px;
  font-size: 13px;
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

.tracked {
  margin-top: 10px;
}
.tracked-title {
  margin: 0;
}
.state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 6px 0 10px;
}
.tag {
  margin-left: 6px;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 500;
}
.candidates {
  border-top: 1px dashed var(--border);
  padding-top: 8px;
}
.candidates-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.retry {
  border-top: 1px dashed var(--border);
  padding-top: 8px;
}
.recent {
  margin-top: 18px;
}
.recent h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}
.small {
  font-size: 12px;
}
.footer-note {
  margin: 14px 2px 0;
}
</style>
