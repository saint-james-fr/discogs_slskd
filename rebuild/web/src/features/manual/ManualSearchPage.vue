<script setup lang="ts">
/**
 * Manual search (P6): the typed words go to **Soulseek**, and what comes back is ranked by the same engine the
 * collection hunts use. Nothing here involves Discogs until the user wants a catalog to go with the folder — the
 * link is optional and comes later, so this page works with Discogs disconnected.
 *
 * The screen is built around one idea from the brainstorm: a manual search answers "what does the network have for
 * these words", which is a question about peers, not about the collection. So there is no Discogs box, no "add to
 * collection", and nothing is written until a suggestion is picked.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, onMounted, ref } from "vue";
import { RouterLink, useRouter } from "vue-router";

import { commands, errorMessage, type LookupDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";
import type { SelectOption } from "@/shared/ui/UiSelect.vue";
import UiSegmentedControl, { type Segment } from "@/shared/ui/UiSegmentedControl.vue";
import UiSortControl from "@/shared/ui/UiSortControl.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { canSearch, readStoredMode, type SearchMode, searchWords, storeMode } from "./manual-mode";

const router = useRouter();
const client = useQueryClient();

/** The mode survives a reload; a fresh window starts in release mode. */
const mode = ref<SearchMode>(readStoredMode(typeof localStorage === "undefined" ? undefined : localStorage));
const modeOptions: Segment<SearchMode>[] = [
  { value: "release", label: "Release" },
  { value: "track", label: "Track" },
];

const typed = ref("");
const track = ref("");

const remember = () => {
  storeMode(typeof localStorage === "undefined" ? undefined : localStorage, mode.value);
};

/** The words actually sent: in track mode they include the track's title. */
const words = computed(() => searchWords(typed.value, mode.value, track.value));

const found = ref<LookupDto | null>(null);

const search = useMutation({
  mutationFn: () => commands.lookupSoulseek(words.value, mode.value),
  onSuccess: (lookup) => {
    found.value = lookup;
  },
});

/**
 * The answers arrive ranked by completeness and the quality order; the order line says that, and offers the two ways
 * a collector re-reads the same answers without searching again.
 */
type ResultOrder = "best" | "peer" | "tier";

const ORDER_OPTIONS = [
  { value: "best", label: "Best match" },
  { value: "peer", label: "Peer" },
  { value: "tier", label: "Format" },
] as const satisfies readonly SelectOption<ResultOrder>[];

const order = ref<ResultOrder>("best");

const suggestions = computed(() => {
  const found = search.data.value;
  if (!found) {
    return [];
  }
  const ranked = [...found.suggestions];
  if (order.value === "peer") {
    return ranked.sort((a, b) => a.peer.localeCompare(b.peer));
  }
  if (order.value === "tier") {
    return ranked.sort((a, b) => a.tier.localeCompare(b.tier));
  }
  return ranked;
});

const searchError = computed(() => {
  const failure = search.error.value;
  return failure ? errorMessage(failure) : undefined;
});

/** Picking runs the search again on the other side, so this is a few seconds of "asking Soulseek" too. */
const keep = useMutation({
  mutationFn: (rank: number) => commands.pickSuggestion(words.value, mode.value, rank),
  onSuccess: async (id) => {
    await client.invalidateQueries();
    await router.push({ name: "release", params: { id } });
  },
});

const keepError = computed(() => {
  const failure = keep.error.value;
  return failure ? errorMessage(failure) : undefined;
});

/** Earlier picks are "Other" releases, so nothing else lists them (13.4). */
const recent = useQuery({
  queryKey: ["manual-recent"] as const,
  queryFn: () => commands.recentManualSearches(),
});

const tone = (check: string): PillTone => {
  switch (check) {
    case "clean":
      return "ok";
    case "unverified":
      return "warn";
    default:
      return "bad";
  }
};

const checkWord = (check: string): string => {
  switch (check) {
    case "clean":
      return "Sound";
    case "unverified":
      return "Unchecked";
    default:
      return "Suspect";
  }
};

onMounted(() => {
  void recent.refetch();
});
</script>

<template>
  <section class="manual" aria-labelledby="manual-title">
    <UiPageHeader title="Search Soulseek" title-id="manual-title" />
    <p class="note">
      Ask the network for something. Nothing found here joins your collection until you pick it.
    </p>
    <form class="form" @submit.prevent="search.mutate()">
      <UiSegmentedControl
        v-model="mode"
        label="Search mode"
        :options="modeOptions"
        @update:model-value="remember"
      />
      <UiTextField
        v-model="typed"
        class="words"
        label="Artist and title"
        size="sm"
        placeholder="Broadcast Tender Buttons"
      />
      <UiTextField
        v-if="mode === 'track'"
        v-model="track"
        class="track"
        label="Track"
        size="sm"
        placeholder="Paper Girl"
      />
      <UiButton
        type="submit"
        size="sm"
        variant="primary"
        icon="search"
        :busy="search.isPending.value"
        :disabled="!canSearch(typed, mode, track)"
        >Search Soulseek</UiButton
      >
    </form>
    <p class="note">
      {{
        mode === "release"
          ? "Release mode groups answers by folder"
          : "Track mode finds one file, even inside an album"
      }}
      — ranked by completeness, then your format order, with a size check on every file.
    </p>
    <p v-if="searchError" role="alert">{{ searchError }}</p>
    <p v-if="keepError" role="alert">{{ keepError }}</p>

    <template v-if="found">
      <p class="note" role="status">
        {{ found.suggestions.length }}
        {{ found.suggestions.length === 1 ? "answer" : "answers" }} for “{{ found.query }}”
        <template v-if="found.hidden > 0"> · {{ found.hidden }} hidden by the size check </template>
      </p>
      <UiSortControl
        v-model="order"
        label="Sort by"
        :options="ORDER_OPTIONS"
        :count="suggestions.length"
        count-word="answers"
      />
      <UiEmptyState
        v-if="suggestions.length === 0"
        icon="search"
        title="Nothing found"
        body="Try fewer words, or the artist's name on its own."
      />
      <ul v-else class="results" aria-label="Soulseek results">
        <li
          v-for="suggestion in suggestions"
          :key="`${suggestion.peer}-${suggestion.directory}-${String(suggestion.rank)}`"
        >
          <span class="rank">#{{ suggestion.rank }}</span>
          <span class="rec">
            <span class="rec-title">{{ suggestion.name }}</span>
            <span class="rec-meta">
              {{ suggestion.peer }} · {{ suggestion.files }} files ·
              {{ suggestion.tier.toUpperCase().replace("_", " ") }}
              <template v-if="suggestion.incomplete"> · may be short</template>
              <template v-if="suggestion.flaggedFiles > 0">
                · {{ suggestion.flaggedFiles }} flagged
              </template>
            </span>
          </span>
          <UiPill :tone="tone(suggestion.check)">{{ checkWord(suggestion.check) }}</UiPill>
          <UiButton
            size="sm"
            :busy="keep.isPending.value"
            :disabled="keep.isPending.value"
            @click="keep.mutate(suggestion.rank)"
            >This one</UiButton
          >
        </li>
      </ul>
    </template>

    <template v-if="(recent.data.value?.length ?? 0) > 0">
      <h2 id="earlier-title">Earlier searches</h2>
      <ul class="results" aria-labelledby="earlier-title">
        <li v-for="entry in recent.data.value" :key="entry.release">
          <span class="rank" aria-hidden="true" />
          <span class="rec">
            <RouterLink class="rec-title" :to="{ name: 'release', params: { id: entry.release } }"
              ><strong>{{ entry.artist }}</strong> — {{ entry.title }}</RouterLink
            >
            <span v-if="entry.query" class="rec-meta">searched “{{ entry.query }}”</span>
          </span>
        </li>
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

/* One row, like every other filter line: mode, words, track, search. Narrowing scrolls rather than stacking. */
.form {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--space-sm);
  overflow-x: auto;
  scrollbar-width: none;
}

.form > * {
  flex: 0 0 auto;
}

/* The words take the line's spare width, so the Search button ends at the right edge instead of stopping short in
   the middle of the page. */
.words {
  flex: 1 1 240px;
}

.track {
  flex: 1 1 160px;
}

.note {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.results {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.results li {
  display: grid;
  grid-template-columns: 3rem minmax(0, 1fr) 6rem 6rem;
  align-items: center;
  gap: var(--space-md);
  min-height: var(--size-row);
  padding-block: var(--space-xs);
}

.results li + li {
  border-block-start: 1px solid var(--color-line);
}

.rank {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  font-variant-numeric: tabular-nums;
}

.rec {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.rec-title,
.rec-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-title {
  color: inherit;
}

.rec-meta {
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}
</style>
