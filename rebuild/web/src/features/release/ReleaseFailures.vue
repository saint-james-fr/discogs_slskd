<script setup lang="ts">
/**
 * What the app gave up on for this release, and why. Unlike the Jobs monitor, these rows are never cleared: they are
 * the release's own memory of a track that did not arrive.
 */
import type { JobFailureDto } from "@/shared/ipc";
import { jobKindLabel, jobOriginLabel } from "@/shared/job-text";
import UiPill from "@/shared/ui/UiPill.vue";

const { failures } = defineProps<{ failures: readonly JobFailureDto[] }>();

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
</script>

<template>
  <section v-if="failures.length > 0" class="failures" aria-labelledby="failures-title">
    <h2 id="failures-title">Job failures</h2>
    <p class="note">
      Work that gave up on this release, with the reason it gave. These records survive clearing the Jobs
      page.
    </p>
    <ul class="list" aria-labelledby="failures-title">
      <li v-for="(failure, index) in failures" :key="`${String(failure.at)}-${String(index)}`">
        <div class="head">
          <time class="at">{{ when(failure.at) }}</time>
          <UiPill tone="bad">{{ failure.track === null ? "Release" : `Track ${failure.track}` }}</UiPill>
          <span class="kind">{{ jobKindLabel(failure.kind) }}</span>
          <span class="meta">{{ jobOriginLabel(failure.origin) }} · attempt {{ failure.attempts }}</span>
        </div>
        <p class="reason" :title="failure.reason">{{ failure.reason }}</p>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.failures {
  display: grid;
  gap: var(--space-sm);
}

.failures h2 {
  margin: 0;
  font-size: var(--font-size-title-3);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-title-3);
}

.note {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

/* A bounded box like the timeline: the record can be long, the page should not be. */
.list {
  display: grid;
  max-height: 14rem;
  margin: 0;
  padding: 0;
  padding-inline-end: var(--space-sm);
  overflow-y: auto;
  overscroll-behavior: contain;
  list-style: none;
}

.list li {
  display: grid;
  gap: var(--space-2xs);
  padding-block: var(--space-sm);
  font-size: var(--font-size-callout);
}

.list li + li {
  border-block-start: var(--border-hairline) solid var(--color-line);
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}

.at {
  min-width: 6.5rem;
  color: var(--color-fg-3);
  font-variant-numeric: tabular-nums;
}

.kind {
  font-weight: var(--font-weight-medium);
}

.meta {
  color: var(--color-fg-3);
}

/* The whole reason, wrapped: a truncated reason is not a diagnostic. */
.reason {
  margin: 0;
  color: var(--color-fg-2);
  line-height: var(--line-height-callout);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
</style>
