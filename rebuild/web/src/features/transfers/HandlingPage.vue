<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { RouterLink } from "vue-router";

import { releaseKeys } from "@/app/queries";
import { commands } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

import { HANDLING_EMPTY, handlingLine } from "./handling-text";

/**
 * Handling (10.3): failures the app is still retrying on its own. Its own destination, not a section of Transfers —
 * the question here is "what is the app retrying", and the answer is not a transfer that is moving.
 */
const client = useQueryClient();

const handling = useQuery({ queryKey: ["handling"] as const, queryFn: () => commands.getHandling() });

const rows = computed(() => handling.data.value ?? []);

const retryOne = useMutation({
  mutationFn: (releaseId: number) => commands.retryRelease(releaseId),
  onSuccess: () => {
    void client.invalidateQueries({ queryKey: ["handling"] });
    void client.invalidateQueries({ queryKey: releaseKeys.lists() });
  },
});
</script>

<template>
  <section class="handling" aria-labelledby="handling-title" :aria-busy="handling.isPending.value">
    <UiPageHeader title="Handling" title-id="handling-title">
      <template v-if="rows.length > 0" #status>
        {{ rows.length }} {{ rows.length === 1 ? "track" : "tracks" }} retrying
      </template>
    </UiPageHeader>
    <UiSkeleton v-if="handling.isPending.value" shape="row" :lines="2" />
    <UiEmptyState
      v-else-if="handling.isError.value"
      icon="alert"
      role="alert"
      title="Could not load Handling"
      body="The app's store did not answer."
    />
    <UiEmptyState
      v-else-if="rows.length === 0"
      icon="check"
      title="Nothing to retry"
      :body="HANDLING_EMPTY"
    />
    <ul v-else class="list">
      <li v-for="row in rows" :key="`${String(row.release)}-${row.track}`">
        <RouterLink class="rec" :to="{ name: 'release', params: { id: row.release } }">
          <span class="rec-title">{{ row.artist }} — {{ row.title }}</span>
          <span class="rec-meta">{{ row.track }} · {{ handlingLine(row) }}</span>
        </RouterLink>
        <UiButton size="sm" :disabled="retryOne.isPending.value" @click="retryOne.mutate(row.release)"
          >Try now</UiButton
        >
      </li>
    </ul>
    <p v-if="retryOne.error.value" role="alert">The retry could not be started.</p>
  </section>
</template>

<style scoped>
.handling {
  display: grid;
  gap: var(--space-lg);
}

.list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}

.list li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-md);
  min-height: var(--size-row);
  padding-block: var(--space-xs);
}

.list li + li {
  border-block-start: 1px solid var(--color-line);
}

.rec {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
  color: inherit;
  text-decoration: none;
}

.rec-title,
.rec-meta {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rec-meta {
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}
</style>
