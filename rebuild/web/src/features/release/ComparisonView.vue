<script setup lang="ts">
import { computed } from "vue";

import type { CandidateDto, TrackRow } from "@/shared/ipc";
import { tierLabel } from "@/shared/quality-tier";
import UiPill from "@/shared/ui/UiPill.vue";

import { sizeCheck } from "./candidate-text";

/** `columns`: indexes into `candidates`, best first (at most three). */
const { candidates, columns, tracks } = defineProps<{
  candidates: readonly CandidateDto[];
  columns: readonly number[];
  tracks: readonly TrackRow[];
}>();

const compared = computed(() =>
  columns.flatMap((index) => {
    const candidate = candidates[index];
    return candidate ? [{ rank: index + 1, candidate }] : [];
  }),
);
</script>

<template>
  <section class="comparison" aria-labelledby="comparison-title">
    <h2 id="comparison-title">Compare candidates</h2>
    <p>
      The top candidate misses tracks that a candidate in another format has. Better quality or more tracks is
      your call.
    </p>
    <table aria-labelledby="comparison-title">
      <thead>
        <tr>
          <th scope="col">Track</th>
          <th v-for="column in compared" :key="column.rank" scope="col">
            {{ column.rank }}. {{ column.candidate.peer }} · {{ tierLabel[column.candidate.tier] }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(track, index) in tracks" :key="track.position">
          <th scope="row">{{ track.position }} {{ track.title }}</th>
          <td v-for="column in compared" :key="column.rank">
            <UiPill v-if="column.candidate.covers[index]" tone="ok" icon="check">Has it</UiPill>
            <UiPill v-else>Missing</UiPill>
          </td>
        </tr>
        <tr>
          <th scope="row">Files</th>
          <td v-for="column in compared" :key="column.rank">{{ column.candidate.files }}</td>
        </tr>
        <tr>
          <th scope="row">Size check</th>
          <td v-for="column in compared" :key="column.rank">
            <UiPill :tone="sizeCheck(column.candidate).tone">{{ sizeCheck(column.candidate).label }}</UiPill>
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>

<style scoped>
.comparison {
  display: grid;
  gap: var(--space-md);
}
</style>
