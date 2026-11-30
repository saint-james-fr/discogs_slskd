<script setup lang="ts">
/**
 * Jobs: the background queue, on its own page. Rows are one problem — a release, a kind of work, and the latest
 * reason — not one per attempt, and only ten show at a time so a queue with hundreds of failures stays readable.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";

import { jobsQuery } from "@/app/queries";
import { commands, errorMessage, type JobGroupDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";
import UiSegmentedControl, { type Segment } from "@/shared/ui/UiSegmentedControl.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

type JobState = "failed" | "running" | "queued";
type JobFilter = "all" | JobState;

const STATE: Record<JobState, { label: string; tone: PillTone }> = {
  failed: { label: "Failed", tone: "bad" },
  running: { label: "Running", tone: "accent" },
  queued: { label: "Queued", tone: "neutral" },
};

const KIND_LABELS: Record<string, string> = {
  cancel_transfers: "Cancel transfers",
  cover_art: "Write cover art",
  discogs_sync: "Sync Discogs",
  fetch_release: "Fetch tracklist",
  file_track: "File track",
  release_search: "Search release",
  request_transfers: "Request transfers",
  track_search: "Search track",
};

const ORIGIN_LABELS: Record<string, string> = {
  auto: "Auto",
  background: "Background",
  mixed: "Mixed origins",
  user: "You",
};

/** Problems per page. Ten is enough to see what is wrong, small enough to keep the next ten one click away. */
const PAGE = 10;

const client = useQueryClient();

const jobs = useQuery(jobsQuery);

/**
 * Failed records are history, not work: deleting them cannot affect a running job. The list is invalidated after
 * the clear so the totals and groups update without a reload.
 */
const clear = useMutation({
  mutationFn: () => commands.clearFailedJobs(),
  onSuccess: () => {
    void client.invalidateQueries({ queryKey: jobsQuery.queryKey });
  },
});

const filter = ref<JobFilter>("all");
const query = ref("");
const limit = ref(PAGE);

const view = computed(() => jobs.data.value);
const groups = computed(() => view.value?.groups ?? []);

const count = (state: JobState) => view.value?.[state] ?? 0;

const filters = computed((): Segment<JobFilter>[] => [
  { value: "all", label: "All", count: view.value?.total ?? 0 },
  { value: "failed", label: "Failed", count: count("failed") },
  { value: "running", label: "Running", count: count("running") },
  { value: "queued", label: "Queued", count: count("queued") },
]);

type TypedGroup = Omit<JobGroupDto, "state"> & { state: JobState };

const isState = (state: string): state is JobState =>
  state === "failed" || state === "running" || state === "queued";

const typedGroups = computed(() => groups.value.filter((group): group is TypedGroup => isState(group.state)));

const jobKind = (kind: string): string => {
  const known = KIND_LABELS[kind];
  if (known !== undefined) {
    return known;
  }
  const words = kind.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const originLabel = (origin: string): string => ORIGIN_LABELS[origin] ?? origin;

const releaseLabel = (artist: string | null, title: string | null): string => {
  if (artist !== null && title !== null) {
    return `${artist} — ${title}`;
  }
  return artist ?? title ?? "Release";
};

const matches = (group: JobGroupDto): boolean => {
  if (filter.value !== "all" && group.state !== filter.value) {
    return false;
  }
  const needle = query.value.trim().toLowerCase();
  if (needle === "") {
    return true;
  }
  return [
    jobKind(group.kind),
    originLabel(group.origin),
    group.state,
    group.release === null ? "Not tied to a release" : releaseLabel(group.releaseArtist, group.releaseTitle),
    group.lastError,
  ]
    .filter((value): value is string => typeof value === "string")
    .some((value) => value.toLowerCase().includes(needle));
};

const visible = computed(() => typedGroups.value.filter(matches));
const shown = computed(() => visible.value.slice(0, limit.value));
const remaining = computed(() => Math.max(0, visible.value.length - limit.value));

/** The one fact worth putting above the list: how many releases are actually failing. */
const failedReleases = computed(() => {
  const found = new Map<string, { release: number | null; label: string }>();
  for (const group of groups.value) {
    if (group.state !== "failed") {
      continue;
    }
    const key = group.release === null ? "none" : String(group.release);
    if (!found.has(key)) {
      found.set(key, {
        release: group.release,
        label:
          group.release === null
            ? "not tied to a release"
            : releaseLabel(group.releaseArtist, group.releaseTitle),
      });
    }
  }
  return [...found.values()];
});

const soleFailedRelease = computed(() =>
  failedReleases.value.length === 1 ? (failedReleases.value[0] ?? null) : null,
);

watch([filter, query], () => {
  limit.value = PAGE;
});

const showMore = () => {
  limit.value += PAGE;
};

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

const timeLine = (group: JobGroupDto): string => {
  switch (group.state) {
    case "queued":
      return `Due ${when(group.runAfter)}`;
    case "running":
      return `Started ${when(group.lastAttemptAt)}`;
    case "failed":
      return `Last tried ${when(group.lastAttemptAt)}`;
    default:
      return when(group.lastAttemptAt);
  }
};

const attemptLine = (group: JobGroupDto): string =>
  group.attempts === 0
    ? "Not tried yet"
    : `Attempt ${String(group.attempts)} of ${String(group.maxAttempts)}`;

const clearFilters = () => {
  filter.value = "all";
  query.value = "";
};

const clearLine = computed(() => {
  const removed = clear.data.value;
  return removed === undefined
    ? undefined
    : `Cleared ${removed.toLocaleString()} failed ${removed === 1 ? "job" : "jobs"}.`;
});

const clearError = computed(() => {
  const failure = clear.error.value;
  return failure ? errorMessage(failure) : undefined;
});

const confirmClear = () => {
  const failed = count("failed");
  const confirmed = window.confirm(
    `Delete ${failed.toLocaleString()} failed job ${failed === 1 ? "record" : "records"}?\n\n` +
      "Running and queued work is untouched, and nothing in your library is deleted.",
  );
  if (confirmed) {
    clear.mutate();
  }
};

const busy = computed(() => jobs.isFetching.value);
</script>

<template>
  <section class="section" aria-labelledby="jobs-title" :aria-busy="jobs.isPending.value">
    <header class="section-head">
      <h2 id="jobs-title">Jobs</h2>
      <p class="section-note">
        Background work the app has queued, is running, or has given up on. One row is one problem — a release
        and a kind of work — not one row per attempt, and only the ten most recent show at a time.
      </p>
    </header>

    <div class="monitor">
      <UiSegmentedControl v-model="filter" class="states" label="Job state" :options="filters" />
      <UiTextField
        v-model="query"
        class="search"
        type="search"
        size="sm"
        label="Filter jobs"
        hide-label
        placeholder="Kind, release, or error"
      />
      <UiButton size="sm" icon="refresh" :busy="busy" @click="jobs.refetch()">Refresh</UiButton>
    </div>

    <div v-if="count('failed') > 0" class="focus-row">
      <p class="focus">
        <strong>{{ count("failed") }} failed</strong>
        on {{ failedReleases.length }} {{ failedReleases.length === 1 ? "release" : "releases" }}.
        <template v-if="soleFailedRelease">
          <template v-if="soleFailedRelease.release !== null">
            All on
            <RouterLink :to="{ name: 'release', params: { id: soleFailedRelease.release } }">
              {{ soleFailedRelease.label }}
            </RouterLink>
            .
          </template>
          <template v-else>None is tied to a release.</template>
        </template>
      </p>
      <UiButton variant="danger" size="sm" :busy="clear.isPending.value" @click="confirmClear">
        Clear failed jobs
      </UiButton>
    </div>
    <p v-if="clearLine" class="status" role="status">{{ clearLine }}</p>
    <p v-if="clearError" class="error" role="alert">{{ clearError }}</p>

    <UiSkeleton v-if="jobs.isPending.value" shape="text" :lines="4" />
    <UiEmptyState
      v-else-if="jobs.isError.value"
      icon="alert"
      role="alert"
      title="Could not read the job queue"
      :body="errorMessage(jobs.error.value)"
    />
    <UiEmptyState
      v-else-if="(view?.total ?? 0) === 0"
      icon="check"
      title="No background work"
      body="Nothing is queued, running, or failed. Hunts, downloads, and Discogs syncs appear here while they run."
    />
    <UiEmptyState
      v-else-if="visible.length === 0"
      icon="search"
      title="Nothing matches these filters"
      body="No job fits the state and search you picked."
    >
      <UiButton size="sm" @click="clearFilters">Clear filters</UiButton>
    </UiEmptyState>

    <template v-else>
      <ul class="jobs" aria-labelledby="jobs-title">
        <li
          v-for="group in shown"
          :key="`${group.state}-${group.kind}-${String(group.release)}`"
          class="job"
          :data-state="group.state"
        >
          <div class="job-head">
            <UiPill :tone="STATE[group.state].tone">{{ STATE[group.state].label }}</UiPill>
            <span class="job-kind">{{ jobKind(group.kind) }}</span>
            <span v-if="group.count > 1" class="job-count">× {{ group.count }}</span>
            <span class="job-origin">{{ originLabel(group.origin) }}</span>
            <span class="job-time">{{ timeLine(group) }}</span>
          </div>
          <div class="job-sub">
            <RouterLink
              v-if="group.release !== null"
              class="job-release"
              :to="{ name: 'release', params: { id: group.release } }"
            >
              {{ releaseLabel(group.releaseArtist, group.releaseTitle) }}
            </RouterLink>
            <span v-else class="job-release muted">Not tied to a release</span>
            <span class="job-attempt">{{ attemptLine(group) }}</span>
          </div>
          <div v-if="group.lastError" class="reason">
            <span class="reason-label">Latest reason</span>
            <!-- The whole error, wrapped: a truncated reason is not a diagnostic. -->
            <p class="reason-text" :title="group.lastError">{{ group.lastError }}</p>
          </div>
        </li>
      </ul>

      <div v-if="visible.length > PAGE" class="more">
        <span class="more-note">Showing {{ shown.length }} of {{ visible.length }} problems</span>
        <UiButton v-if="remaining > 0" size="sm" @click="showMore">
          Show {{ Math.min(PAGE, remaining) }} more
        </UiButton>
        <UiButton v-else variant="plain" size="sm" @click="limit = PAGE">Show fewer</UiButton>
      </div>
    </template>

    <p class="footnote">
      Something keeps failing?
      <RouterLink :to="{ name: 'settings', query: { section: 'diagnostics' } }">
        Save a diagnostics bundle
      </RouterLink>
      — it includes this queue, the checks, and both log tails.
    </p>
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
  max-width: 64ch;
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.monitor {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-sm) var(--space-md);
}

.states {
  grid-column: 1 / -1;
  justify-self: start;
}

.search {
  min-width: 0;
}

/* One line above the list, because "959 failed on 1 release" is the thing to see first. */
.focus-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
}

.focus {
  flex: 1 1 18rem;
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.focus strong {
  color: var(--color-bad);
  font-weight: var(--font-weight-semibold);
}

.focus a {
  color: var(--color-link);
}

.jobs {
  display: grid;
  margin: 0;
  padding: 0;
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  list-style: none;
}

.job {
  display: grid;
  gap: var(--space-xs);
  padding: var(--space-md) var(--space-lg);
  font-size: var(--font-size-callout);
}

.job + .job {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.job-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}

.job-kind {
  color: var(--color-fg);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
}

.job-count {
  padding-inline: var(--space-xs);
  border-radius: var(--radius-pill);
  background-color: var(--color-panel-3);
  color: var(--color-fg-on-raised);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.job-origin,
.job-attempt,
.job-time {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
}

.job-origin {
  padding-inline: var(--space-xs);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-pill);
}

.job-time {
  margin-inline-start: auto;
  font-variant-numeric: tabular-nums;
}

.job-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-sm);
}

.job-release {
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  text-decoration: none;
}

a.job-release:hover {
  color: var(--color-fg);
  text-decoration: underline;
}

.muted {
  color: var(--color-fg-3);
}

.reason {
  display: grid;
  gap: var(--space-2xs);
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-sm);
  background-color: var(--color-bad-soft);
}

.reason-label {
  color: var(--color-bad);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  letter-spacing: var(--tracking-caps);
  text-transform: uppercase;
}

/* Wrapped and selectable: a reason is read and often pasted into a report. */
.reason-text {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.more {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
}

.more-note {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  font-variant-numeric: tabular-nums;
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

.footnote {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.footnote a {
  color: var(--color-link);
}

@media (width <= 720px) {
  .job-time {
    margin-inline-start: 0;
  }
}
</style>
