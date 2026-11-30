<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";

import { releaseKeys } from "@/app/queries";
import { commands, errorMessage, type JobRowDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

import ConnectionsPanel from "./ConnectionsPanel.vue";
import LiveActivity from "./LiveActivity.vue";

const client = useQueryClient();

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

/**
 * Repairing a rollup touches derived data only, so it needs no confirmation. The releases it rewrote are announced
 * by the backend; the diagnostics read is invalidated here so the verdict updates without a reload.
 */
const repair = useMutation({
  mutationFn: () => commands.repairRollups(),
  onSuccess: () => {
    void client.invalidateQueries({ queryKey: ["diagnostics"] });
    void client.invalidateQueries({ queryKey: releaseKeys.lists() });
  },
});

const repairLine = computed(() => {
  const repaired = repair.data.value;
  return repaired === undefined
    ? undefined
    : `Repaired ${repaired.toLocaleString()} ${repaired === 1 ? "release" : "releases"}.`;
});

const repairError = computed(() => {
  const failure = repair.error.value;
  return failure ? errorMessage(failure) : undefined;
});

/** "Jan 4, 14:32": the page never prints raw milliseconds. */
const when = (at: number | null): string =>
  at === null
    ? "time unknown"
    : new Date(at).toLocaleString(undefined, {
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        month: "short",
      });

/** A job's own time: when it is due, when it started, or when it last failed. */
const jobTime = (job: JobRowDto): string => {
  switch (job.state) {
    case "queued":
      return `due ${when(job.runAfter)}`;
    case "running":
      return `started ${when(job.lastAttemptAt)}`;
    case "failed":
      return `tried ${when(job.lastAttemptAt)}`;
    default:
      return when(job.lastAttemptAt);
  }
};

/** `request_transfers` reads as words, not as a schema key. */
const jobKind = (kind: string): string => {
  const words = kind.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const jobSummary = computed(() => {
  const jobs = view.value?.jobs ?? [];
  if (jobs.length === 0) {
    return undefined;
  }
  const count = (state: string) => jobs.filter((job) => job.state === state).length;
  const failed = count("failed");
  const latest = jobs
    .filter((job) => job.state === "failed" && job.lastAttemptAt !== null)
    .reduce<number | null>(
      (newest, job) =>
        job.lastAttemptAt !== null && (newest === null || job.lastAttemptAt > newest)
          ? job.lastAttemptAt
          : newest,
      null,
    );
  return {
    failed,
    running: count("running"),
    queued: count("queued"),
    latest,
  };
});
</script>

<template>
  <section
    class="section diagnostics"
    aria-labelledby="diagnostics-title"
    :aria-busy="diagnostics.isPending.value"
  >
    <header class="section-head">
      <h2 id="diagnostics-title">Diagnostics</h2>
      <p class="section-note">
        Inspect live background activity, verify app health checks, and export a diagnostics bundle for bug
        reports.
      </p>
    </header>

    <UiSettingsGroup
      title="Export a report"
      title-id="bundle-title"
      description="Collects health checks, recent activity, and configuration status (without secrets) into one file you can share."
    >
      <UiSettingsRow label="Diagnostics bundle">
        <template v-if="view" #meta>
          <UiPill :tone="view.ok ? 'ok' : 'bad'">{{ view.ok ? "Healthy" : "Needs a look" }}</UiPill>
        </template>
        <UiButton icon="download" size="sm" :busy="save.isPending.value" @click="save.mutate()">
          Save a bundle
        </UiButton>
      </UiSettingsRow>
      <UiSettingsRow v-if="saveLine || saveError" layout="stacked">
        <p v-if="saveLine" class="status" role="status">{{ saveLine }}</p>
        <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      </UiSettingsRow>
    </UiSettingsGroup>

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

    <!-- The same table the Connections section shows: "is everything it needs actually there?" belongs here too. -->
    <ConnectionsPanel />

    <template v-if="view">
      <UiSettingsGroup
        title="Checks"
        title-id="checks-title"
        description="Integrity checks run against your database, folders, and background services."
      >
        <div class="list-wrap">
          <ul class="checks" aria-labelledby="checks-title">
            <li v-for="check in view.checks" :key="check.id" :data-ok="check.ok ? 'true' : undefined">
              <div class="check-line">
                <UiPill :tone="check.ok ? 'ok' : 'bad'">{{ check.ok ? "OK" : "Attention" }}</UiPill>
                <span class="check-name">{{ check.name }}</span>
                <span class="check-detail">{{ check.detail }}</span>
                <!-- The one action a failing check has, on the row it belongs to and at its trailing edge. -->
                <UiButton
                  v-if="!check.ok && check.id === 'rollup'"
                  variant="primary"
                  size="sm"
                  icon="refresh"
                  :busy="repair.isPending.value"
                  @click="repair.mutate()"
                >
                  Repair rollups
                </UiButton>
              </div>
              <!-- A failing check says what it means and what can be done, instead of leaving the reader stuck. -->
              <p v-if="!check.ok" class="check-hint">{{ check.hint }}</p>
            </li>
          </ul>
          <p v-if="repairLine" class="status" role="status">{{ repairLine }}</p>
          <p v-if="repairError" class="error" role="alert">{{ repairError }}</p>
        </div>
        <template v-if="failed.length === 0" #footer>
          <p class="note">Every check passes, so the pages can trust what the store says.</p>
        </template>
      </UiSettingsGroup>

      <UiSettingsGroup
        title="Jobs"
        title-id="jobs-title"
        description="Background tasks currently queued, running, or failed."
      >
        <div class="list-wrap">
          <p v-if="view.jobs.length === 0" class="note">Nothing is queued or failed.</p>
          <template v-else>
            <p v-if="jobSummary" class="job-summary">
              {{ jobSummary.failed }} failed · {{ jobSummary.running }} running ·
              {{ jobSummary.queued }} queued
              <template v-if="jobSummary.failed > 0">
                · last failure
                {{ jobSummary.latest === null ? "time unknown" : when(jobSummary.latest) }}
              </template>
            </p>
            <ul class="jobs" aria-labelledby="jobs-title">
              <li v-for="job in view.jobs" :key="job.id" :data-state="job.state">
                <div class="job-line">
                  <UiPill
                    :tone="job.state === 'failed' ? 'bad' : job.state === 'running' ? 'accent' : 'neutral'"
                  >
                    {{ job.state }}
                  </UiPill>
                  <span class="job-kind">{{ jobKind(job.kind) }}</span>
                  <span class="job-meta">attempt {{ job.attempts }} · {{ jobTime(job) }}</span>
                </div>
                <!-- The whole reason, wrapped rather than clipped: a truncated error is not a diagnostic. -->
                <p v-if="job.lastError" class="job-error" :title="job.lastError">{{ job.lastError }}</p>
              </li>
            </ul>
          </template>
        </div>
      </UiSettingsGroup>
    </template>
  </section>
</template>

<style scoped>
.diagnostics {
  display: grid;
  gap: var(--space-lg);
  align-content: start;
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

/* The lists can be long: cap their height so the section heading and the verdict stay in view while scrolling. */
.list-wrap {
  max-height: 22rem;
  padding: var(--space-md) var(--space-xl);
  overflow-y: auto;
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
  padding-block: var(--space-sm);
  font-size: var(--font-size-callout);
}

.checks li + li,
.jobs li + li {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.check-line,
.job-line {
  display: grid;
  gap: var(--space-md);
}

/* A failing check can carry its own action at the trailing edge; the job line is label, kind, time. */
.check-line {
  grid-template-columns: 6rem minmax(0, 14rem) minmax(0, 1fr) auto;
  align-items: center;
}

.job-line {
  grid-template-columns: 6rem minmax(0, 14rem) minmax(0, 1fr);
  align-items: baseline;
}

/* The explanation lines up under the check's name, clear of the pill column. */
.check-hint,
.job-error {
  margin-inline-start: calc(6rem + var(--space-md));
}

.check-hint {
  margin-block: var(--space-2xs) 0;
  color: var(--color-fg-2);
  line-height: var(--line-height-callout);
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

.job-summary {
  margin: 0 0 var(--space-sm);
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
}

/* The whole failure reason: wrapped, selectable, and hoverable in full. */
.job-error {
  margin-block: var(--space-2xs) 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.note {
  margin: 0;
  font-size: var(--font-size-callout);
}

.status {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}
</style>
