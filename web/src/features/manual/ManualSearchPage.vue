<script setup lang="ts">
/**
 * Manual search (P6): three fields, an optional Discogs link, and what Soulseek answers.
 *
 * Nothing here joins the collection until a Download is pressed, and the download takes the folder the page is
 * showing — the lookup is stored by the backend, not replayed. Leaving the page and coming back keeps the results
 * (`manual-store.ts` owns them), which is the difference between a search and a form.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import {
  commands,
  errorMessage,
  events,
  type CatalogDto,
  type MatchDto,
  type SuggestionDto,
} from "@/shared/ipc";
import { TIERS } from "@/shared/quality-tier";
import UiButton from "@/shared/ui/UiButton.vue";
import UiChoiceCard from "@/shared/ui/UiChoiceCard.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiProgress from "@/shared/ui/UiProgress.vue";
import UiSortControl from "@/shared/ui/UiSortControl.vue";
import type { SelectOption } from "@/shared/ui/UiSelect.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";
import UiVisuallyHidden from "@/shared/ui/UiVisuallyHidden.vue";

import DiscogsLinkField from "./DiscogsLinkField.vue";
import ManualResultRow from "./ManualResultRow.vue";
import { canSearch, catalogLine, deepLinkFromQuery, matchLine, wordsOf } from "./manual-search";
import { manualState } from "./manual-store";

const state = manualState;
const fields = state.fields;

/** The answer order the list offers. Best is the engine's, which already means completeness then format. */
type ResultOrder = "best" | "peer" | "format";

const ORDER_OPTIONS = [
  { value: "best", label: "Best match" },
  { value: "peer", label: "Peer" },
  { value: "format", label: "Format" },
] as const satisfies readonly SelectOption<ResultOrder>[];

const order = ref<ResultOrder>("best");

const suggestions = computed<SuggestionDto[]>(() => {
  const found = state.result;
  if (found === null) {
    return [];
  }
  const ranked = [...found.suggestions];
  switch (order.value) {
    case "peer":
      return ranked.sort((left, right) => left.peer.localeCompare(right.peer));
    case "format":
      return ranked.sort((left, right) => TIERS.indexOf(left.tier) - TIERS.indexOf(right.tier));
    case "best":
      return ranked;
    default: {
      const unhandled: never = order.value;
      return unhandled;
    }
  }
});

/** What the chip under the form says. The catalog from the last search wins: it has the tracklist. */
const linked = computed<{
  artist: string;
  title: string;
  thumbUrl: string | null;
  line: string;
  tracks: number | null;
} | null>(() => {
  const catalog: CatalogDto | null = state.result?.catalog ?? null;
  if (catalog !== null) {
    return {
      artist: catalog.artist,
      title: catalog.title,
      thumbUrl: catalog.thumbUrl,
      line: catalogLine(catalog),
      tracks: catalog.tracks.length,
    };
  }
  if (state.linked === null) {
    return null;
  }
  const match: MatchDto = state.linked;
  return {
    artist: match.artist,
    title: match.title,
    thumbUrl: match.thumbUrl,
    line: matchLine(match),
    tracks: null,
  };
});

const waitingForFirstResult = computed(
  () => state.searching && (state.result?.suggestions.length ?? 0) === 0,
);

/** The only live number slskd gives before a search settles: how many peers have answered. */
const peersSoFar = computed(() =>
  state.searching && state.peers > 0
    ? `${String(state.peers)} ${state.peers === 1 ? "peer has" : "peers have"} answered so far`
    : undefined,
);

const noResults = computed(
  () => state.result !== null && !state.searching && state.result.suggestions.length === 0,
);

/** The words actually sent, when they had to be narrowed to get an answer. */
const retriedQuery = computed(() => {
  const found = state.result;
  if (found === null || state.searching || found.query === "") {
    return null;
  }
  return found.query === wordsOf(fields) ? null : found.query;
});

const emptyBody = computed(() => {
  const found = state.result;
  if (found === null) {
    return "";
  }
  if (found.peers === 0) {
    return "Soulseek didn't answer. Check the engine on the Soulseek page, then try again.";
  }
  return `${String(found.peers)} ${found.peers === 1 ? "peer answered" : "peers answered"}, but none held a folder for these words. Try fewer words, or just the artist.`;
});

/** Anything worth clearing: typed words, a linked release, or answers on screen. */
const hasSomething = computed(() => canSearch(fields) || state.linked !== null || state.result !== null);

/** Back to the empty page, and any search still running is ignored when it lands. */
const clearAll = () => {
  state.requestId = "";
  fields.artist = "";
  fields.title = "";
  fields.track = "";
  state.linked = null;
  state.result = null;
  state.error = "";
  state.searching = false;
  state.expanded = null;
  state.downloads = {};
  state.statusLine = "";
  state.peers = 0;
};

/** Editing any field means the search on screen is no longer what the fields say: drop it, link and all. */
const edited = () => {
  state.linked = null;
  state.error = "";
  state.statusLine = "";
  if (state.result !== null) {
    state.result = null;
    state.downloads = {};
    state.expanded = null;
  }
};

/** Picking a Discogs hit: the fields become its credit, and the next search is judged against its tracklist. */
const link = (match: MatchDto) => {
  state.linked = match;
  fields.artist = match.artist;
  fields.title = match.title;
  state.result = null;
  state.downloads = {};
  state.expanded = null;
  state.error = "";
};

const newRequest = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const route = useRoute();
const router = useRouter();

/** The last link this page applied, so re-rendering cannot start the same search twice. */
const appliedLink = ref("");
let pendingRun: (() => void) | undefined;

/**
 * A release row's Manual search arrives as `?artist=…&track=…&run=1`: fill the three fields, reset the previous
 * answer, start the search when asked, then drop the query so Back or reload does not replay it.
 */
const applyDeepLink = (startRun = true) => {
  const link = deepLinkFromQuery(route.query);
  if (link === null) {
    return;
  }
  // Always strip the query, even when this exact link was already applied: a reload must not replay it.
  void router.replace({ name: "manual-search" });
  const key = JSON.stringify([link.fields, link.run]);
  if (appliedLink.value === key) {
    return;
  }
  appliedLink.value = key;
  state.requestId = "";
  state.searching = false;
  state.fields.artist = link.fields.artist;
  state.fields.title = link.fields.title;
  state.fields.track = link.fields.track;
  state.linked = null;
  state.result = null;
  state.error = "";
  state.statusLine = "";
  state.expanded = null;
  state.downloads = {};
  state.peers = 0;
  if (link.run) {
    if (startRun) {
      void run();
    } else {
      pendingRun = () => void run();
    }
  }
};

const run = async () => {
  if (!canSearch(fields) || state.searching) {
    return;
  }
  const request = newRequest();
  state.requestId = request;
  state.searching = true;
  state.error = "";
  state.statusLine = "";
  state.result = null;
  state.downloads = {};
  state.expanded = null;
  state.peers = 0;
  try {
    const found = await commands.lookupSoulseek(
      request,
      fields.artist,
      fields.title,
      fields.track,
      state.linked?.discogs ?? null,
    );
    if (state.requestId === request) {
      state.result = found;
    }
  } catch (failure) {
    if (state.requestId === request) {
      state.error = errorMessage(failure);
    }
  } finally {
    if (state.requestId === request) {
      state.searching = false;
    }
  }
};

const download = async (suggestion: SuggestionDto, positions: string[] | null) => {
  const found = state.result;
  if (found === null || found.searchId === 0) {
    return;
  }
  if (state.downloads[suggestion.rank]?.status === "starting") {
    return;
  }
  state.downloads[suggestion.rank] = { status: "starting" };
  try {
    const release = await commands.downloadSuggestion(found.searchId, suggestion.rank, positions);
    state.downloads[suggestion.rank] = { status: "started", release };
    state.statusLine =
      positions === null
        ? `Download started for ${suggestion.name}.`
        : `Download started for one track of ${suggestion.name}.`;
  } catch (failure) {
    state.downloads[suggestion.rank] = { status: "failed", error: errorMessage(failure) };
  }
};

/** The strict download refused a file the matcher doubts and the user chose to take the folder anyway. */
const downloadAnyway = async (suggestion: SuggestionDto) => {
  const found = state.result;
  if (found === null || found.searchId === 0) {
    return;
  }
  if (state.downloads[suggestion.rank]?.status === "starting") {
    return;
  }
  state.downloads[suggestion.rank] = { status: "starting" };
  try {
    const release = await commands.downloadSuggestionUnverified(found.searchId, suggestion.rank);
    state.downloads[suggestion.rank] = { status: "started", release };
    state.statusLine = `Download started for ${suggestion.name}.`;
  } catch (failure) {
    state.downloads[suggestion.rank] = { status: "failed", error: errorMessage(failure) };
  }
};

const toggle = (suggestion: SuggestionDto) => {
  state.expanded = state.expanded === suggestion.rank ? null : suggestion.rank;
};

// Each poll of the running search: slskd 0.26 writes its answers only at completion, so in practice this brings the
// live peer count; a slskd that exposes responses earlier also fills the list in.
let stopListening: (() => void) | undefined;
let unmounted = false;

onMounted(async () => {
  // Seed the fields immediately; only the search itself waits for the progress listener below.
  applyDeepLink(false);
  const unlisten = await events.lookupProgress.listen(({ payload }) => {
    if (payload.requestId !== state.requestId) {
      return;
    }
    state.peers = payload.peers;
    state.result = {
      searchId: state.result?.searchId ?? 0,
      query: state.result?.query ?? wordsOf(state.fields),
      catalog: payload.catalog,
      suggestions: payload.suggestions,
      hidden: payload.hidden,
      peers: payload.peers,
      files: payload.files,
    };
  });
  if (unmounted) {
    unlisten();
    return;
  }
  stopListening = unlisten;
  // Start the linked search only after progress events are being heard.
  pendingRun?.();
  pendingRun = undefined;
});

watch(
  () => route.query,
  () => {
    if (route.name === "manual-search") {
      applyDeepLink();
    }
  },
);

onBeforeUnmount(() => {
  unmounted = true;
  stopListening?.();
});
</script>

<template>
  <section class="manual" aria-labelledby="manual-title">
    <UiPageHeader
      eyebrow="Hunt"
      title="Manual search"
      title-id="manual-title"
      description="Search Soulseek by artist, release or track, then take a folder."
    >
      <template #status>
        <UiButton v-if="hasSomething" variant="plain" size="sm" @click="clearAll">Clear</UiButton>
      </template>
    </UiPageHeader>

    <form class="form" @submit.prevent="run">
      <UiTextField
        :model-value="fields.artist"
        class="artist"
        icon="user"
        label="Artist"
        hide-label
        placeholder="Artist"
        size="sm"
        @update:model-value="
          (value: string) => {
            fields.artist = value;
            edited();
          }
        "
      />
      <DiscogsLinkField
        v-model="fields.title"
        class="title"
        :artist="fields.artist"
        :selected="state.linked"
        :disabled="state.searching"
        @update:model-value="
          (value: string) => {
            fields.title = value;
            edited();
          }
        "
        @select="link"
      />
      <UiTextField
        :model-value="fields.track"
        class="track"
        icon="music"
        label="Track"
        hide-label
        placeholder="Track (optional)"
        size="sm"
        @update:model-value="
          (value: string) => {
            fields.track = value;
            edited();
          }
        "
      />
      <UiButton
        type="submit"
        size="sm"
        variant="primary"
        icon="search"
        :busy="state.searching"
        :disabled="!canSearch(fields) || state.searching"
      >
        Search
      </UiButton>
    </form>

    <UiChoiceCard
      v-if="linked"
      :title="`${linked.artist} — ${linked.title}`"
      :meta="
        [linked.line, linked.tracks !== null ? `${String(linked.tracks)} tracks` : null]
          .filter((part): part is string => part !== null && part !== '')
          .join(' · ') || undefined
      "
      selected
    >
      <template #leading>
        <UiCover :url="linked.thumbUrl" size="sm" />
      </template>
    </UiChoiceCard>

    <UiVisuallyHidden>
      <span role="status">{{ state.statusLine }}</span>
    </UiVisuallyHidden>

    <UiProgress v-if="waitingForFirstResult" :detail="peersSoFar" />
    <p v-if="state.error" class="error" role="alert">{{ state.error }}</p>

    <UiEmptyState
      v-if="state.result === null && !state.searching"
      icon="search"
      title="Find a folder on Soulseek"
      body="Search by artist and release, or add a track. Result folders stay here when you leave the page."
    />

    <template v-if="state.result !== null">
      <p v-if="retriedQuery" class="note" role="status">
        Soulseek blocks some search phrases, so it retried as “{{ retriedQuery }}”.
      </p>
      <UiSortControl v-if="suggestions.length > 1" v-model="order" label="Sort by" :options="ORDER_OPTIONS" />
      <UiEmptyState v-if="noResults" icon="search" title="Nothing found" :body="emptyBody" />
      <ul v-else class="results" aria-label="Soulseek results">
        <ManualResultRow
          v-for="suggestion in suggestions"
          :key="suggestion.rank"
          :suggestion="suggestion"
          :catalog="state.result.catalog"
          :expanded="state.expanded === suggestion.rank"
          :download="state.downloads[suggestion.rank]"
          :searching="state.searching"
          @toggle="toggle(suggestion)"
          @download="(positions) => download(suggestion, positions)"
          @download-anyway="downloadAnyway(suggestion)"
        />
      </ul>
    </template>
  </section>
</template>

<style scoped>
.manual {
  display: grid;
  gap: var(--space-md);
  align-content: start;
}

/* One line when there is room, two when there is not: artist, release, track, then the action. No overflow
   container, because the release field's Discogs list has to escape the bar rather than be clipped by it. */
.form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}

.form > * {
  flex: 0 0 auto;
}

.artist {
  flex: 1 1 160px;
}

.title {
  flex: 1.4 1 220px;
}

.track {
  flex: 1 1 150px;
}

.note {
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}

.results {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
