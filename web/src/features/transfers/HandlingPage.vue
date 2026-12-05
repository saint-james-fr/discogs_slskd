<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";

import { releaseKeys } from "@/app/queries";
import { commands } from "@/shared/ipc";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiListRow from "@/shared/ui/UiListRow.vue";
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

/** The row grammar is shared; only these three tracks belong to Handling. */
const rowGrid = "grid-cols-[var(--size-row)_minmax(0,1fr)_auto]";
</script>

<template>
  <section
    class="handling grid gap-lg"
    aria-labelledby="handling-title"
    :aria-busy="handling.isPending.value"
  >
    <UiPageHeader
      eyebrow="Hunt"
      title="Handling"
      title-id="handling-title"
      description="Failures the app is still retrying on its own. Stop the wait here, or open the release."
    >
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
    <ul v-else class="list m-0 grid list-none divide-y divide-line p-0">
      <li v-for="row in rows" :key="`${String(row.release)}-${row.track}`">
        <UiListRow
          :to="{ name: 'release', params: { id: row.release } }"
          :thumb-url="row.thumbUrl"
          :artist="row.artist"
          :title="row.title"
          :meta="`${row.track} · ${handlingLine(row)}`"
          action="Try now"
          reveal-action
          :class="rowGrid"
          @action="retryOne.mutate(row.release)"
        />
      </li>
    </ul>
    <p v-if="retryOne.error.value" role="alert">The retry could not be started.</p>
  </section>
</template>
