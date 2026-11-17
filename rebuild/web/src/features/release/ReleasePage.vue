<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { useRouter } from "vue-router";

import { lastLibraryQuery } from "@/app/last-library-query";
import { releaseKeys } from "@/app/queries";
import { commands, errorMessage, openInBrowser, type TrackRow } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import { releaseStatus } from "@/shared/release-status";

const { releaseId } = defineProps<{ releaseId: number }>();

const router = useRouter();

const release = useQuery({
  queryKey: computed(() => releaseKeys.detail(releaseId)),
  queryFn: ({ queryKey }) => commands.getRelease(queryKey[2]),
});

const view = computed(() => release.data.value ?? undefined);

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

const trackState = (track: TrackRow) => {
  if (track.filed) {
    return { label: "In library", tone: "ok" } as const;
  }
  return track.wanted
    ? ({ label: "Wanted", tone: "accent" } as const)
    : ({ label: "Not wanted", tone: "neutral" } as const);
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
        <template v-if="view.discogsUrl" #actions>
          <UiButton icon="link" @click="openOnDiscogs(view.discogsUrl)">Open on Discogs</UiButton>
        </template>
      </UiPageHeader>
      <p v-if="openError" role="alert">{{ openError }}</p>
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
          <tr v-for="track in view.tracks" :key="track.position">
            <td>{{ track.position }}</td>
            <td>{{ track.title }}</td>
            <td>{{ duration(track) }}</td>
            <td>
              <UiPill :tone="trackState(track).tone">{{ trackState(track).label }}</UiPill>
            </td>
          </tr>
        </tbody>
      </table>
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
</style>
