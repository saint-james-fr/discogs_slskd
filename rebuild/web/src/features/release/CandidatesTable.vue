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
        <td :title="candidate.directory">
          <!-- S7: a peer that let queues expire is toned, so its lower rank reads as a record rather than a mystery. -->
          <span :class="{ 'burned-peer': candidate.queueBurns > 0 }">{{ candidate.peer }}</span>
          <span
            v-if="candidate.queueBurns > 0"
            class="burn-note"
            :title="`Let ${String(candidate.queueBurns)} ${candidate.queueBurns === 1 ? 'queue' : 'queues'} time out`"
            >· queue expired {{ candidate.queueBurns }}×</span
          >
        </td>
        <td>{{ tierLabel[candidate.tier] }}</td>
        <td>{{ holds(candidate, trackCount) }}</td>
        <td>
          <UiPill :tone="sizeCheck(candidate).tone">{{ sizeCheck(candidate).label }}</UiPill>
        </td>
        <td class="notes">
          <UiPill v-if="candidate.belowFloor" tone="warn">Below your lowest quality</UiPill>
          <UiPill v-if="candidate.partial">Partial copy</UiPill>
          <UiPill
            v-if="candidate.covers.some((covered, index) => covered && !candidate.verified[index])"
            tone="warn"
            >Unverified match</UiPill
          >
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
/* A peer with a record is quiet-warn, not red: it is still a candidate, just not the first one. */
.burned-peer {
  color: var(--color-warn);
}

.burn-note {
  margin-inline-start: var(--space-xs);
  font-size: var(--font-size-caption);
  color: var(--color-fg-3);
}

.notes {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}
</style>
