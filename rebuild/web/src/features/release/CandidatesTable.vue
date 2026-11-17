<script setup lang="ts">
import type { CandidateDto } from "@/shared/ipc";
import { tierLabel } from "@/shared/quality-tier";
import UiPill from "@/shared/ui/UiPill.vue";

import { availability, holds, sizeCheck } from "./candidate-text";

defineProps<{ candidates: readonly CandidateDto[]; trackCount: number }>();
</script>

<template>
  <table aria-labelledby="candidates-title" aria-describedby="candidates-order">
    <thead>
      <tr>
        <th scope="col">Rank</th>
        <th scope="col">Peer</th>
        <th scope="col">Format</th>
        <th scope="col">Holds</th>
        <th scope="col">Size check</th>
        <th scope="col">Notes</th>
        <th scope="col">Availability</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="(candidate, index) in candidates" :key="`${candidate.peer}\n${candidate.directory}`">
        <td>{{ index + 1 }}</td>
        <td :title="candidate.directory">{{ candidate.peer }}</td>
        <td>{{ tierLabel[candidate.tier] }}</td>
        <td>{{ holds(candidate, trackCount) }}</td>
        <td>
          <UiPill :tone="sizeCheck(candidate).tone">{{ sizeCheck(candidate).label }}</UiPill>
        </td>
        <td class="notes">
          <UiPill v-if="candidate.belowFloor" tone="warn">Below your minimum quality</UiPill>
          <UiPill v-if="candidate.partial">Partial copy</UiPill>
          <UiPill v-if="candidate.foundBy.kind === 'track_search'"
            >Found for track {{ candidate.foundBy.position }}</UiPill
          >
        </td>
        <td>{{ availability(candidate) }}</td>
      </tr>
    </tbody>
  </table>
</template>

<style scoped>
.notes {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}
</style>
