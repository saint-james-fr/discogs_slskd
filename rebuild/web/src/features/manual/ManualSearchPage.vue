<script setup lang="ts">
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed, onMounted, ref } from "vue";
import { RouterLink, useRouter } from "vue-router";

import { settingsQuery } from "@/app/queries";
import { commands, errorMessage, type MatchDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSegmentedControl, { type Segment } from "@/shared/ui/UiSegmentedControl.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { canSearch, type SearchMode, readStoredMode, searchWords, storeMode } from "./manual-mode";

const router = useRouter();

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

const found = ref<MatchDto[]>([]);
const searched = ref(false);

const search = useMutation({
  mutationFn: () => commands.searchDiscogs(words.value, 10),
  onSuccess: (matches) => {
    found.value = matches;
    searched.value = true;
  },
});

const errors = computed(() => {
  const failure = search.error.value;
  return failure ? errorMessage(failure) : undefined;
});

/** Keeping a pick opens the release it became, where it can be hunted like any other. */
const keep = useMutation({
  mutationFn: (discogs: number) => commands.keepManualRelease(discogs),
  onSuccess: async (id) => {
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

/** Whether Discogs is connected at all, so the page says why a search would fail rather than letting it fail. */
const settings = useQuery(settingsQuery);

const discogsReady = computed(() => settings.data.value?.discogsConnected ?? false);

onMounted(() => {
  void recent.refetch();
});
</script>

<template>
  <section class="manual" aria-labelledby="manual-title">
    <UiPageHeader title="Search Discogs" title-id="manual-title" />
    <p v-if="settings.data.value && !discogsReady" class="note" role="status">
      Connect Discogs in Settings to search it.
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
        label="Artist and title"
        size="sm"
        placeholder="Broadcast Tender Buttons"
      />
      <UiTextField v-if="mode === 'track'" v-model="track" label="Track" size="sm" placeholder="Paper Girl" />
      <UiButton
        type="submit"
        variant="primary"
        size="sm"
        icon="search"
        :busy="search.isPending.value"
        :disabled="!canSearch(typed, mode, track) || !discogsReady"
        >Search</UiButton
      >
    </form>
    <p v-if="errors" role="alert">{{ errors }}</p>
    <p v-if="keepError" role="alert">{{ keepError }}</p>

    <template v-if="searched">
      <UiEmptyState
        v-if="found.length === 0"
        icon="search"
        title="Nothing found"
        body="Try fewer words, or the artist's name on its own."
      />
      <ul v-else class="results" aria-label="Discogs results">
        <li v-for="match in found" :key="match.discogs">
          <span class="cover">
            <img v-if="match.thumbUrl" :src="match.thumbUrl" alt="" loading="lazy" />
          </span>
          <span class="rec">
            <span class="rec-title"
              ><strong>{{ match.artist }}</strong> — {{ match.title }}</span
            >
            <span class="rec-meta">{{
              [match.year, match.label, match.format, match.catalogNumber].filter(Boolean).join(" · ")
            }}</span>
          </span>
          <UiButton
            size="sm"
            :busy="keep.isPending.value"
            :disabled="keep.isPending.value"
            @click="keep.mutate(match.discogs)"
            >Keep</UiButton
          >
        </li>
      </ul>
    </template>

    <template v-if="(recent.data.value?.length ?? 0) > 0">
      <h2 id="earlier-title">Earlier searches</h2>
      <ul class="results" aria-labelledby="earlier-title">
        <li v-for="entry in recent.data.value" :key="entry.release">
          <span class="cover" aria-hidden="true" />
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

.form {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: var(--space-md);
}

.note {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.results {
  margin: 0;
  padding: 0;
  list-style: none;
}

.results li {
  display: grid;
  grid-template-columns: var(--size-row) minmax(0, 1fr) 6rem;
  align-items: center;
  gap: var(--space-md);
  min-height: var(--size-row);
  padding-block: var(--space-xs);
}

.results li + li {
  border-block-start: 1px solid var(--color-line);
}

.cover {
  display: block;
  width: var(--size-row);
  height: var(--size-row);
  border-radius: var(--radius-sm);
  background: var(--color-panel-2);
}

.cover img {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: var(--radius-sm);
  object-fit: cover;
}

.rec {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.rec-title,
.rec-meta {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rec-title {
  color: inherit;
}

.rec-meta {
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}
</style>
