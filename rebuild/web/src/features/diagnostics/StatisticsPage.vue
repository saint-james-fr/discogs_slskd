<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";

import { commands } from "@/shared/ipc";
import { releaseStatus } from "@/shared/release-status";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiSummaryStrip, { type SummaryCell } from "@/shared/ui/UiSummaryStrip.vue";

const stats = useQuery({
  queryKey: ["statistics"] as const,
  queryFn: () => commands.getStatistics(),
});

const view = computed(() => stats.data.value);

/**
 * The accounting buckets, in the order they read as a story: what is done, what nobody started, what is running,
 * then what is waiting on the user. Every release is in exactly one, so the numbers add up to the total.
 */
const buckets = computed(() => {
  const accounting = view.value?.accounting;
  if (!accounting) {
    return [];
  }
  return [
    { label: "In library", value: accounting.inLibrary, tone: "ok" as const },
    { label: "Never hunted", value: accounting.notHunted, tone: "neutral" as const },
    { label: "Working", value: accounting.working, tone: "accent" as const },
    { label: "Searched, no match", value: accounting.searchedNoMatch, tone: "warn" as const },
    { label: "Waiting on you", value: accounting.waitingOnYou, tone: "warn" as const },
  ];
});

const funnel = computed(() =>
  (view.value?.funnel ?? []).map((row) => {
    // The status arrives as the stored key; the library's labels are the one place those words live.
    const known = Object.hasOwn(releaseStatus, row.status);
    return {
      label: known ? releaseStatus[row.status as keyof typeof releaseStatus].label : row.status,
      count: row.count,
    };
  }),
);

const share = (value: number) => {
  const total = view.value?.accounting.total ?? 0;
  return total === 0 ? "0%" : `${String(Math.round((value / total) * 100))}%`;
};

/**
 * The reference's hero row: four big numbers that answer "how is the collection doing" before any list. This app has
 * the same numbers as the accounting buckets below; the strip is the glance, the list is the exact reading.
 */
const hero = computed((): SummaryCell[] => {
  const accounting = view.value?.accounting;
  if (!accounting) {
    return [];
  }
  return [
    { label: "In library", value: accounting.inLibrary, icon: "album", tone: "ok" },
    { label: "Never hunted", value: accounting.notHunted, icon: "search", tone: "warn" },
    { label: "Waiting on you", value: accounting.waitingOnYou, icon: "alert", tone: "bad" },
    { label: "Working now", value: accounting.working, icon: "activity", tone: "accent" },
  ];
});
</script>

<template>
  <section class="statistics" aria-labelledby="statistics-title" :aria-busy="stats.isPending.value">
    <UiPageHeader title="Statistics" title-id="statistics-title">
      <template v-if="view" #status>{{ view.accounting.total }} releases</template>
    </UiPageHeader>
    <UiSkeleton v-if="stats.isPending.value" shape="text" :lines="4" />
    <UiEmptyState
      v-else-if="stats.isError.value"
      icon="alert"
      role="alert"
      title="Could not load statistics"
      body="The app's store did not answer."
    />
    <template v-else-if="view">
      <!-- The glance first: four numbers that answer "how is the collection doing" before any list. -->
      <UiSummaryStrip :cells="hero" />
      <h2 id="accounting-title">Where every release is</h2>
      <ul class="buckets" aria-labelledby="accounting-title">
        <li v-for="bucket in buckets" :key="bucket.label" :data-tone="bucket.tone">
          <span class="bucket-label">{{ bucket.label }}</span>
          <span class="bucket-count">{{ bucket.value.toLocaleString() }}</span>
          <span class="bucket-share">{{ share(bucket.value) }}</span>
        </li>
      </ul>
      <p class="note">
        {{ view.accounting.total.toLocaleString() }} releases in all.
        {{ view.filedTracks.toLocaleString() }} tracks filed.
        <template v-if="view.failedTransfers > 0">
          {{ view.failedTransfers.toLocaleString() }} downloads have failed at least once.
        </template>
      </p>

      <h2 id="funnel-title">By status</h2>
      <ul class="funnel" aria-labelledby="funnel-title">
        <li v-for="row in funnel" :key="row.label">
          <span>{{ row.label }}</span>
          <span class="count">{{ row.count.toLocaleString() }}</span>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.statistics {
  display: grid;
  gap: var(--space-md);
  align-content: start;
}

.buckets {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.buckets li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 6rem 4rem;
  align-items: baseline;
  gap: var(--space-md);
  padding-block: var(--space-2xs);
  font-size: var(--font-size-callout);
}

.bucket-count {
  text-align: end;
  font-variant-numeric: tabular-nums;
  font-weight: var(--font-weight-medium);
}

.bucket-share {
  text-align: end;
  color: var(--color-fg-3);
  font-variant-numeric: tabular-nums;
}

.note {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.funnel {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.funnel li {
  display: flex;
  justify-content: space-between;
  gap: var(--space-md);
  font-size: var(--font-size-callout);
}

.buckets li + li,
.funnel li + li {
  border-block-start: 1px solid var(--color-line);
}

.funnel .count {
  font-variant-numeric: tabular-nums;
  color: var(--color-fg-2);
}
</style>
