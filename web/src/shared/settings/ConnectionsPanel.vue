<script setup lang="ts">
/**
 * Connections (story 14.4): the engine, the port peers dial, and the three folders, in one grouped table.
 * It answers "is everything the app needs actually there?" before the user has to read a failure somewhere else.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";

import { commands, errorMessage, type ConnectionDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";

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

/**
 * The three folder paths, when the detail is the aligned-folders sentence. Anything else (a nested-root
 * warning, an unreadable folder, "not chosen yet") is prose, not paths, and falls through to a plain line.
 */
const FOLDER_DETAIL = /^Downloads (.+), incomplete (.+), library (.+)\.$/;

const folderPaths = (detail: string): { label: string; path: string }[] | null => {
  const match = FOLDER_DETAIL.exec(detail);
  if (match === null) {
    return null;
  }
  const [, downloads, incomplete, library] = match;
  if (downloads === undefined || incomplete === undefined || library === undefined) {
    return null;
  }
  return [
    { label: "Downloads", path: downloads },
    { label: "Incomplete", path: incomplete },
    { label: "Library", path: library },
  ];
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
    <header class="section-head">
      <h2 id="connections-title">Connections</h2>
      <p class="section-note">
        Live health of the Soulseek engine, your inbound port, and the three music folders.
      </p>
    </header>

    <UiSettingsGroup>
      <div class="table-wrap">
        <table class="connections" aria-labelledby="connections-title">
          <tbody>
            <tr v-for="row in view" :key="row.name">
              <th scope="row">{{ row.name }}</th>
              <td>
                <UiPill :tone="tone(row.link)">{{ word(row.link) }}</UiPill>
              </td>
              <td class="detail">
                <ul v-if="folderPaths(row.detail)" class="paths">
                  <li v-for="entry in folderPaths(row.detail) ?? []" :key="entry.label">
                    <span class="path-label">{{ entry.label }}</span>
                    <span class="path-value" :title="entry.path">{{ entry.path }}</span>
                  </li>
                </ul>
                <template v-else>{{ row.detail }}</template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <UiSettingsRow
        label="Re-check connections"
        description="Runs a fresh check across the engine, folders, and external inbound port reachability."
        hint="Port reachability requires a quick network round trip, so it only runs when you ask."
      >
        <UiButton size="sm" icon="refresh" :busy="refresh.isPending.value" @click="refresh.mutate()">
          Check again
        </UiButton>
      </UiSettingsRow>
    </UiSettingsGroup>

    <p v-if="refresh.error.value" class="error" role="alert">{{ errorMessage(refresh.error.value) }}</p>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: var(--space-lg);
}

.section-head {
  display: grid;
  gap: var(--space-2xs);
}

.section-head h2 {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-title-2);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-title-2);
}

.section-note {
  max-width: 60ch;
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.table-wrap {
  padding: var(--space-xs) var(--space-xl);
}

/* A real table, so the pills line up down the page and the detail column starts at one x-position for every row. */
.connections {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.connections th {
  padding: var(--space-md) var(--space-md) var(--space-md) 0;
  color: var(--color-fg);
  font-weight: var(--font-weight-medium);
  text-align: start;
  vertical-align: baseline;
  white-space: nowrap;
}

.connections td {
  padding: var(--space-md) 0;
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

.detail {
  color: var(--color-fg-2);
}

/* One labelled line per root, so a long path list reads as three facts rather than one run-on sentence. */
.paths {
  display: grid;
  gap: var(--space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.paths li {
  display: grid;
  grid-template-columns: 5.5rem minmax(0, 1fr);
  align-items: baseline;
  gap: var(--space-md);
}

.path-label {
  color: var(--color-fg-3);
}

.path-value {
  overflow: hidden;
  color: var(--color-fg-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}
</style>
