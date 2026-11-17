<script setup lang="ts">
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { lastLibraryQuery } from "@/app/last-library-query";
import { engineStatusQuery, releaseKeys } from "@/app/queries";
import { commands, errorMessage, openInBrowser, type TrackRow } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import { releaseStatus } from "@/shared/release-status";
import { transferLine } from "@/shared/transfer-text";

import { trackState } from "./candidate-text";
import CandidatesTable from "./CandidatesTable.vue";
import ComparisonView from "./ComparisonView.vue";

const { releaseId } = defineProps<{ releaseId: number }>();

const router = useRouter();

const release = useQuery({
  queryKey: computed(() => releaseKeys.detail(releaseId)),
  queryFn: ({ queryKey }) => commands.getRelease(queryKey[2]),
});

const view = computed(() => release.data.value ?? undefined);

const engine = useQuery(engineStatusQuery);

/** Hunting starts or stops here; the release's new state arrives as a notice. */
const hunt = useMutation({
  mutationFn: (start: boolean) => (start ? commands.huntRelease(releaseId) : commands.stopHunt(releaseId)),
});
const huntError = computed(() => (hunt.error.value ? errorMessage(hunt.error.value) : undefined));

/** Stays busy until the notice refetch shows the hunt actually started or stopped. */
const huntAwaitingNotice = ref<boolean | null>(null);
const huntBusy = computed(() => hunt.isPending.value || huntAwaitingNotice.value !== null);

watch(
  () => view.value?.release.hunting,
  (hunting) => {
    if (huntAwaitingNotice.value !== null && hunting === huntAwaitingNotice.value) {
      huntAwaitingNotice.value = null;
    }
  },
);

const toggleHunt = (start: boolean) => {
  huntAwaitingNotice.value = start;
  hunt.mutate(start, {
    onError: () => {
      huntAwaitingNotice.value = null;
    },
  });
};

/** A hunt has something to look for only while a wanted track is missing from the library. */
const huntable = computed(() => {
  const status = view.value?.release.status;
  return status === "not_hunted" || status === "hunting" || status === "candidates_found";
});

const download = useMutation({
  mutationFn: () => commands.downloadBest(releaseId),
});
const downloadError = computed(() => (download.error.value ? errorMessage(download.error.value) : undefined));

const canDownload = computed(() => {
  const current = view.value;
  if (!current || current.candidates.length === 0) {
    return false;
  }
  return current.release.status === "candidates_found" || current.release.status === "transferring";
});

/** Stays busy until the notice refetch shows transfers starting. */
const downloadAwaitingNotice = ref(false);
const downloadBusy = computed(() => download.isPending.value || downloadAwaitingNotice.value);

watch(
  () => view.value?.activeTransfers.length,
  (count) => {
    if (downloadAwaitingNotice.value && count !== undefined && count > 0) {
      downloadAwaitingNotice.value = false;
    }
  },
);

const queueDownload = () => {
  downloadAwaitingNotice.value = true;
  download.mutate(undefined, {
    onError: () => {
      downloadAwaitingNotice.value = false;
    },
  });
};

/** Searches don't fail: a queued one waits for a slot or for Soulseek, and says which. */
const searchLine = computed(() => {
  const current = view.value;
  if (!current) {
    return undefined;
  }
  switch (current.release.search) {
    case "searching":
      return "Searching Soulseek…";
    case "queued":
      if (engine.isPending.value || engine.isError.value) {
        return "Search waiting for Soulseek.";
      }
      if (engine.data.value && !engine.data.value.ready) {
        return `Search waiting for Soulseek: ${engine.data.value.detail}`;
      }
      return "Search queued; it starts when a search slot is free.";
    case "idle":
      if (current.lastSearch) {
        const { query, found } = current.lastSearch;
        return `Last search: “${query}”, ${String(found)} ${found === 1 ? "candidate" : "candidates"} kept.`;
      }
      return undefined;
    default: {
      const unhandled: never = current.release.search;
      return unhandled;
    }
  }
});

/** Back to the list as the user left it (filters, page) when they came from there. */
const backToLibrary = () => {
  if (typeof router.options.history.state.back === "string") {
    router.back();
  } else {
    void router.push({ name: "library", query: lastLibraryQuery.value });
  }
};

const openError = ref<string>();

const openOnDiscogs = async (url: string) => {
  openError.value = undefined;
  try {
    await openInBrowser(url);
  } catch (error) {
    openError.value = `The browser did not open: ${errorMessage(error)}`;
  }
};

const details = computed(() => {
  const current = view.value;
  if (!current) {
    return [];
  }
  return [
    { term: "Artist", value: current.release.artist },
    { term: "Year", value: current.release.year?.toString() },
    { term: "Label", value: current.label },
    { term: "Catalog number", value: current.catalogNumber },
    { term: "Format", value: current.format },
    { term: "Genres", value: current.genres.join(", ") },
    { term: "Styles", value: current.styles.join(", ") },
  ].filter((detail): detail is { term: string; value: string } => Boolean(detail.value));
});

const duration = (track: TrackRow) => {
  if (track.durationSeconds === null) {
    return "—";
  }
  const minutes = Math.floor(track.durationSeconds / 60);
  const seconds = String(track.durationSeconds % 60).padStart(2, "0");
  return `${String(minutes)}:${seconds}`;
};
</script>

<template>
  <section
    class="release"
    :aria-labelledby="view ? 'release-title' : undefined"
    :aria-label="view ? undefined : 'Release'"
    :aria-busy="release.isPending.value"
  >
    <div class="back">
      <UiButton variant="plain" size="sm" icon="chevron-left" @click="backToLibrary">Library</UiButton>
    </div>
    <UiSkeleton v-if="release.isPending.value" shape="text" :lines="6" />
    <UiEmptyState
      v-else-if="release.isError.value"
      icon="alert"
      role="alert"
      title="Could not load this release"
      body="The app's store did not answer. Restart the app; if it happens again, the log says why."
    />
    <UiEmptyState
      v-else-if="!view"
      icon="album"
      title="This release is not in the library"
      body="It may have been removed since this page was opened."
    />
    <template v-else>
      <UiPageHeader :title="view.release.title" title-id="release-title">
        <template #status>
          <UiPill :tone="releaseStatus[view.release.status].tone">
            {{ releaseStatus[view.release.status].label }}
          </UiPill>
        </template>
        <template #actions>
          <UiButton
            v-if="view.release.hunting || huntable"
            :variant="view.release.hunting ? 'default' : 'primary'"
            :icon="view.release.hunting ? 'x-circle' : 'crosshair'"
            :busy="huntBusy"
            @click="toggleHunt(!view.release.hunting)"
            >{{ view.release.hunting ? "Stop hunting" : "Hunt" }}</UiButton
          >
          <UiButton
            v-if="canDownload"
            variant="primary"
            icon="download"
            :busy="downloadBusy"
            @click="queueDownload"
            >Download best</UiButton
          >
          <UiButton v-if="view.discogsUrl" icon="link" @click="openOnDiscogs(view.discogsUrl)"
            >Open on Discogs</UiButton
          >
        </template>
      </UiPageHeader>
      <p v-if="openError" role="alert">{{ openError }}</p>
      <p v-if="huntError" role="alert">{{ huntError }}</p>
      <p v-if="downloadError" role="alert">{{ downloadError }}</p>
      <p v-if="searchLine" role="status">{{ searchLine }}</p>
      <template v-if="view.activeTransfers.length > 0">
        <h2 id="transfers-title">Active transfers</h2>
        <ul class="transfers" aria-labelledby="transfers-title">
          <li v-for="transfer in view.activeTransfers" :key="`${transfer.position}-${transfer.peer}`">
            {{ transferLine(transfer) }}
          </li>
        </ul>
      </template>
      <dl class="details">
        <template v-for="detail in details" :key="detail.term">
          <dt>{{ detail.term }}</dt>
          <dd>{{ detail.value }}</dd>
        </template>
      </dl>
      <h2 id="tracklist-title">Tracklist</h2>
      <p v-if="view.tracks.length === 0">
        {{
          view.release.status === "no_tracks"
            ? "Discogs lists no tracks for this release, or the tracklist hasn't been fetched yet."
            : "No tracks."
        }}
      </p>
      <table v-else aria-labelledby="tracklist-title">
        <thead>
          <tr>
            <th scope="col">Position</th>
            <th scope="col">Title</th>
            <th scope="col">Length</th>
            <th scope="col">State</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(track, index) in view.tracks" :key="track.position">
            <td>{{ track.position }}</td>
            <td>{{ track.title }}</td>
            <td>{{ duration(track) }}</td>
            <td>
              <UiPill :tone="trackState(track, index, view.candidates).tone">{{
                trackState(track, index, view.candidates).label
              }}</UiPill>
            </td>
          </tr>
        </tbody>
      </table>
      <ComparisonView
        v-if="view.contested && view.comparison.length > 1"
        :candidates="view.candidates"
        :columns="view.comparison"
        :tracks="view.tracks"
      />
      <h2 id="candidates-title">Candidates</h2>
      <p v-if="view.candidates.length === 0">
        {{
          view.release.hunting
            ? "Nothing found yet."
            : "No candidates. Hunt this release to look for it on Soulseek."
        }}
      </p>
      <template v-else>
        <p id="candidates-order">
          Best first: tracks held, then format in your order, then the size check and the peer's speed.
        </p>
        <CandidatesTable :candidates="view.candidates" :track-count="view.tracks.length" />
      </template>
    </template>
  </section>
</template>

<style scoped>
.release {
  display: grid;
  gap: var(--space-lg);
}

.back {
  display: flex;
  padding-block-start: var(--space-md);
}

.details {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: var(--space-xs) var(--space-xl);
}

.transfers {
  margin: 0;
  padding-inline-start: var(--space-xl);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}
</style>
