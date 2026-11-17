<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";

import { releaseKeys } from "@/app/queries";
import { commands, type StatusDto } from "@/shared/ipc";

const statusLabel = {
  no_tracks: "No tracklist",
  complete: "In library",
  nothing_wanted: "Nothing wanted",
  transferring: "Downloading",
  hunting: "Hunting",
  not_hunted: "Not hunted",
} as const satisfies Record<StatusDto, string>;

const releases = useQuery({ queryKey: releaseKeys.list(), queryFn: () => commands.listReleases() });
</script>

<template>
  <section aria-labelledby="library-title" class="library">
    <h1 id="library-title" class="title">Library</h1>
    <p v-if="releases.isPending.value">Loading…</p>
    <p v-else-if="releases.isError.value" role="alert">Could not load the library.</p>
    <p v-else-if="releases.data.value?.length === 0">No releases yet.</p>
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
        <tr v-for="release in releases.data.value" :key="release.id">
          <td>{{ release.artist }}</td>
          <td>{{ release.title }}</td>
          <td>{{ release.filed }}/{{ release.wanted }}</td>
          <td>{{ statusLabel[release.status] }}</td>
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

.title {
  margin: 0;
}

.table {
  border-collapse: collapse;
  text-align: left;
}
</style>
