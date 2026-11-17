<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";

import { releaseKeys } from "@/app/queries";
import { commands, type ListRequest, type StatusDto } from "@/shared/ipc";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

const status = {
  no_tracks: { label: "No tracklist", tone: "neutral" },
  complete: { label: "In library", tone: "ok" },
  nothing_wanted: { label: "Nothing wanted", tone: "neutral" },
  transferring: { label: "Downloading", tone: "accent" },
  hunting: { label: "Hunting", tone: "info" },
  not_hunted: { label: "Not hunted", tone: "neutral" },
} as const satisfies Record<StatusDto, { label: string; tone: PillTone }>;

const firstPage: ListRequest = {
  scope: null,
  status: null,
  genre: null,
  decade: null,
  letter: null,
  text: null,
  sort: "artist",
  offset: 0,
  limit: 200,
};

const releases = useQuery({ queryKey: releaseKeys.list(), queryFn: () => commands.listReleases(firstPage) });
</script>

<template>
  <section class="library" aria-labelledby="library-title" :aria-busy="releases.isPending.value">
    <UiPageHeader title="Library" title-id="library-title" />
    <UiSkeleton v-if="releases.isPending.value" shape="row" :lines="4" />
    <UiEmptyState
      v-else-if="releases.isError.value"
      icon="alert"
      role="alert"
      title="Could not load the library"
      body="The app's store did not answer. Restart the app; if it happens again, the log says why."
    />
    <UiEmptyState
      v-else-if="releases.data.value?.total === 0"
      icon="album"
      title="No releases yet"
      body="Releases from your Discogs collection and wantlist appear here."
    />
    <table v-else class="table">
      <thead>
        <tr>
          <th scope="col">Artist</th>
          <th scope="col">Title</th>
          <th scope="col">Tracks</th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="release in releases.data.value?.rows" :key="release.id">
          <td>{{ release.artist }}</td>
          <td>{{ release.title }}</td>
          <td>{{ release.filed }}/{{ release.wanted }}</td>
          <td>
            <UiPill :tone="status[release.status].tone">{{ status[release.status].label }}</UiPill>
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>

<style scoped>
.library {
  display: grid;
  gap: var(--space-lg);
}

.table {
  border-collapse: collapse;
  text-align: left;
}

.table th,
.table td {
  padding-block: var(--space-sm);
  padding-inline: var(--space-md);
}
</style>
