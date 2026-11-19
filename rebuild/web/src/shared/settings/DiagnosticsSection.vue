<script setup lang="ts">
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed } from "vue";

import { commands, errorMessage } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

import LiveActivity from "./LiveActivity.vue";

const diagnostics = useQuery({
  queryKey: ["diagnostics"] as const,
  queryFn: () => commands.getDiagnostics(),
});

const view = computed(() => diagnostics.data.value);
const failed = computed(() => (view.value?.checks ?? []).filter((check) => !check.ok));

/** The bundle is written to a file, so the page gives its path rather than a wall of text. */
const save = useMutation({ mutationFn: () => commands.writeDiagnostics() });

const saveLine = computed(() => {
  const path = save.data.value;
  return path === undefined ? undefined : `Saved to ${path}`;
});

const saveError = computed(() => {
  const failure = save.error.value;
  return failure ? errorMessage(failure) : undefined;
});
</script>

<template>
  <section
    class="section diagnostics"
    aria-labelledby="diagnostics-title"
    :aria-busy="diagnostics.isPending.value"
  >
    <h2 id="diagnostics-title">Diagnostics</h2>
    <p class="note">What every layer reports, and a bundle you can attach to a report.</p>
    <div class="head-actions">
      <UiPill v-if="view" :tone="view.ok ? 'ok' : 'bad'">{{ view.ok ? "Healthy" : "Needs a look" }}</UiPill>
      <UiButton icon="download" size="sm" :busy="save.isPending.value" @click="save.mutate()">
        Save a bundle
      </UiButton>
    </div>
    <p v-if="saveLine" role="status">{{ saveLine }}</p>
    <p v-if="saveError" role="alert">{{ saveError }}</p>
    <UiSkeleton v-if="diagnostics.isPending.value" shape="text" :lines="4" />
    <UiEmptyState
      v-else-if="diagnostics.isError.value"
      icon="alert"
      role="alert"
      title="Could not read the store"
      body="That is itself worth reporting: restart the app and save a bundle."
    />
    <!-- The live half first: what the app is doing is the question this page exists to answer. -->
    <LiveActivity />

    <template v-if="view">
      <h3 id="checks-title">Checks</h3>
      <ul class="checks" aria-labelledby="checks-title">
        <li v-for="check in view.checks" :key="check.name" :data-ok="check.ok ? 'true' : undefined">
          <UiPill :tone="check.ok ? 'ok' : 'bad'">{{ check.ok ? "OK" : "Attention" }}</UiPill>
          <span class="check-name">{{ check.name }}</span>
          <span class="check-detail">{{ check.detail }}</span>
        </li>
      </ul>
      <p v-if="failed.length === 0" class="note">
        Every check passes, so the pages can trust what the store says.
      </p>

      <h3 id="jobs-title">Jobs</h3>
      <p v-if="view.jobs.length === 0" class="note">Nothing is queued or failed.</p>
      <ul v-else class="jobs" aria-labelledby="jobs-title">
        <li v-for="(job, index) in view.jobs" :key="`${job.kind}-${String(index)}`">
          <UiPill :tone="job.state === 'failed' ? 'bad' : job.state === 'running' ? 'accent' : 'neutral'">
            {{ job.state }}
          </UiPill>
          <span class="job-kind">{{ job.kind }}</span>
          <span class="job-meta">
            attempt {{ job.attempts }}<template v-if="job.lastError"> · {{ job.lastError }}</template>
          </span>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.diagnostics {
  display: grid;
  gap: var(--space-md);
  align-content: start;
}

.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-md);
}

.checks,
.jobs {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.checks li,
.jobs li {
  display: grid;
  grid-template-columns: 6rem minmax(0, 14rem) minmax(0, 1fr);
  align-items: baseline;
  gap: var(--space-md);
  padding-block: var(--space-2xs);
  font-size: var(--font-size-callout);
}

.checks li + li,
.jobs li + li {
  border-block-start: 1px solid var(--color-line);
}

.check-name,
.job-kind {
  font-weight: var(--font-weight-medium);
}

.check-detail,
.job-meta,
.note {
  color: var(--color-fg-3);
}

.job-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note {
  margin: 0;
  font-size: var(--font-size-callout);
}
</style>
