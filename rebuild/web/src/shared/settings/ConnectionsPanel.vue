<script setup lang="ts">
/**
 * Connections (story 14.4): the engine, the port peers dial, and the three folders, in one table. It answers "is
 * everything the app needs actually there?" before the user has to read a failure somewhere else.
 *
 * The port is the only row that costs a network round trip, so it is the only one behind a button: everything else is
 * already known, and re-reading it on arrival costs one query.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";

import { commands, errorMessage, type ConnectionDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";

const client = useQueryClient();

const connections = useQuery({
  queryKey: ["connections"] as const,
  queryFn: () => commands.getConnections(),
});

const view = computed(() => connections.data.value);

const tone = (link: ConnectionDto["link"]): PillTone => {
  switch (link) {
    case "ok":
      return "ok";
    case "pending":
      return "info";
    case "fail":
      return "bad";
    case "idle":
      return "neutral";
    default: {
      const never: never = link;
      return never;
    }
  }
};

const word = (link: ConnectionDto["link"]): string => {
  switch (link) {
    case "ok":
      return "OK";
    case "pending":
      return "Starting";
    case "fail":
      return "Problem";
    case "idle":
      return "Off";
    default: {
      const never: never = link;
      return never;
    }
  }
};

/** Re-checks everything, including the port: the one thing that may have changed since the page opened. */
const refresh = useMutation({
  mutationFn: () => commands.getConnections(),
  onSuccess: (rows) => {
    client.setQueryData(["connections"], rows);
  },
});
</script>

<template>
  <section v-if="view" class="section" aria-labelledby="connections-title">
    <h2 id="connections-title">Connections</h2>
    <p class="note">What the app talks to, and whether it is there. It checks the port from outside.</p>
    <table class="connections" aria-labelledby="connections-title">
      <tbody>
        <tr v-for="row in view" :key="row.name">
          <th scope="row">{{ row.name }}</th>
          <td>
            <UiPill :tone="tone(row.link)">{{ word(row.link) }}</UiPill>
          </td>
          <td>{{ row.detail }}</td>
        </tr>
      </tbody>
    </table>
    <p v-if="refresh.error.value" role="alert">{{ errorMessage(refresh.error.value) }}</p>
    <div>
      <UiButton size="sm" icon="refresh" :busy="refresh.isPending.value" @click="refresh.mutate()">
        Check again
      </UiButton>
    </div>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: var(--space-md);
}

.note {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

/* A real table, so the pills line up down the page and the detail column starts at one x-position for every row. */
.connections {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-callout);
}

.connections th {
  padding: var(--space-xs) var(--space-md) var(--space-xs) 0;
  color: var(--color-fg-2);
  text-align: start;
  vertical-align: baseline;
  white-space: nowrap;
}

.connections td {
  padding: var(--space-xs) 0;
  vertical-align: baseline;
}

.connections tr + tr th,
.connections tr + tr td {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

/* As wide as its widest pill and no wider, so the detail column does not start somewhere new per row. */
.connections td:nth-child(2) {
  width: 1%;
  padding-inline-end: var(--space-md);
}
</style>
