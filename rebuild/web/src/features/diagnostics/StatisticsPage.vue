<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";

import { commands } from "@/shared/ipc";
import { releaseStatus } from "@/shared/release-status";
import type { PillTone } from "@/shared/ui/UiPill.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

const stats = useQuery({
  queryKey: ["statistics"] as const,
  queryFn: () => commands.getStatistics(),
});

const view = computed(() => stats.data.value);
const total = computed(() => view.value?.accounting.total ?? 0);

const percent = (value: number, of: number) =>
  of === 0 ? "0%" : `${String(Math.round((value / of) * 100))}%`;

const width = (value: number, of: number) => (of === 0 ? 0 : (value / of) * 100);

type Bucket = {
  label: string;
  value: number;
  tone: PillTone;
  share: string;
  width: number;
};

/**
 * The accounting buckets, in the order they read as a story: what is done, what nobody started, what is running,
 * then what is waiting on the user. Every release is in exactly one, so the numbers add up to the total.
 */
const buckets = computed((): Bucket[] => {
  const accounting = view.value?.accounting;
  if (!accounting) {
    return [];
  }
  const rows: { label: string; value: number; tone: PillTone }[] = [
    { label: "In library", value: accounting.inLibrary, tone: "ok" },
    { label: "Never hunted", value: accounting.notHunted, tone: "neutral" },
    { label: "Working", value: accounting.working, tone: "accent" },
    { label: "No source", value: accounting.searchedNoMatch, tone: "warn" },
    { label: "Waiting on you", value: accounting.waitingOnYou, tone: "bad" },
  ];
  return rows.map((bucket) => ({
    ...bucket,
    share: percent(bucket.value, accounting.total),
    width: width(bucket.value, accounting.total),
  }));
});

/**
 * The hero row: four numbers that answer "how is the collection doing" before any list. Shares of the whole
 * collection for the two outcomes that are shares of it; no-source is a share of what was actually hunted.
 */
const hero = computed(() => {
  const accounting = view.value?.accounting;
  const searched = view.value?.searched;
  if (!accounting || searched === undefined) {
    return [];
  }
  return [
    {
      label: "In library",
      value: accounting.inLibrary,
      share: percent(accounting.inLibrary, accounting.total),
      note: `${accounting.inLibrary.toLocaleString()} of ${accounting.total.toLocaleString()} releases`,
      tone: "ok" as const,
    },
    {
      label: "Hunted at least once",
      value: searched,
      share: percent(searched, accounting.total),
      note: `${searched.toLocaleString()} releases searched`,
      tone: "accent" as const,
    },
    {
      label: "Searched, no source",
      value: accounting.searchedNoMatch,
      share: percent(accounting.searchedNoMatch, searched),
      note:
        searched === 0
          ? "nothing hunted yet"
          : `${percent(accounting.searchedNoMatch, searched)} of hunted releases`,
      tone: "warn" as const,
    },
    {
      label: "Waiting on you",
      value: accounting.waitingOnYou,
      share: percent(accounting.waitingOnYou, accounting.total),
      note: "no tracklist, skipped, or a source to take",
      tone: "bad" as const,
    },
  ];
});

const funnel = computed(() =>
  (view.value?.funnel ?? []).map((row) => {
    // The status arrives as the stored key; the library's labels and tones are the one place those words live.
    const known = Object.hasOwn(releaseStatus, row.status);
    const entry = known ? releaseStatus[row.status as keyof typeof releaseStatus] : null;
    return {
      label: entry?.label ?? row.status,
      tone: entry?.tone ?? ("neutral" as const),
      count: row.count,
    };
  }),
);

const funnelTop = computed(() => Math.max(1, ...funnel.value.map((row) => row.count)));

/** Top genres: how much of each is already in the library, which is the question the stacked bars answer. */
const genres = computed(() =>
  (view.value?.genres ?? []).map((row) => ({
    label: row.genre,
    inLibrary: row.inLibrary,
    total: row.total,
    share: percent(row.inLibrary, row.total),
    width: width(row.inLibrary, row.total),
  })),
);

const enrichment = computed(() => {
  const info = view.value?.enrichment;
  if (!info || info.total === 0) {
    return [];
  }
  return [
    { label: "Genres and styles", value: info.withGenres },
    { label: "Cover art", value: info.withCover },
    { label: "Discogs link", value: info.withDiscogs },
  ].map((row) => ({
    ...row,
    share: percent(row.value, info.total),
    width: width(row.value, info.total),
  }));
});

/** The reason keys are the stored ones; the page says what they mean. */
const FAILURE_LABELS: Record<string, string> = {
  peer_offline: "Peer offline",
  peer_refused: "Peer refused",
  peer_refused_non_sharer: "Peer does not share",
  queue_timeout: "Queue timed out",
  stalled: "Download stalled",
  transfer_lost: "Transfer lost",
  size_check_failed: "File size did not match",
  library_write: "Could not write the file",
  engine_unreachable: "Soulseek unreachable",
};

const failures = computed(() =>
  (view.value?.failures ?? []).map((row) => ({
    label: FAILURE_LABELS[row.reason] ?? row.reason,
    count: row.releases,
  })),
);

const failureTop = computed(() => Math.max(1, ...failures.value.map((row) => row.count)));

const SCOPE_LABELS: Record<string, string> = {
  collection: "Collection",
  wantlist: "Wantlist",
  other: "Other",
};

const scopes = computed(() =>
  (view.value?.byScope ?? []).map((row) => ({
    label: SCOPE_LABELS[row.scope] ?? row.scope,
    count: row.count,
    share: percent(row.count, total.value),
  })),
);
</script>

<template>
  <section class="statistics" aria-labelledby="statistics-title" :aria-busy="stats.isPending.value">
    <UiPageHeader title="Statistics" title-id="statistics-title">
      <template v-if="view" #status>{{ view.accounting.total.toLocaleString() }} releases</template>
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
      <ul class="hero" aria-label="Collection at a glance">
        <li v-for="card in hero" :key="card.label" :data-tone="card.tone">
          <span class="hero-share">{{ card.share }}</span>
          <span class="hero-label">{{ card.label }}</span>
          <span class="hero-value">{{ card.value.toLocaleString() }}</span>
          <span class="hero-note">{{ card.note }}</span>
        </li>
      </ul>

      <section aria-labelledby="accounting-title">
        <h2 id="accounting-title">Where every release is</h2>
        <ul class="bars" aria-labelledby="accounting-title">
          <li v-for="bucket in buckets" :key="bucket.label">
            <span class="bar-label">{{ bucket.label }}</span>
            <span class="track" aria-hidden="true">
              <span class="fill" :data-tone="bucket.tone" :style="{ width: `${bucket.width}%` }" />
            </span>
            <span class="bar-count">{{ bucket.value.toLocaleString() }}</span>
            <span class="bar-share">{{ bucket.share }}</span>
          </li>
        </ul>
        <p class="note">
          {{ view.accounting.total.toLocaleString() }} releases in all.
          {{ view.filedTracks.toLocaleString() }} tracks filed.
          <template v-if="view.failedTransfers > 0">
            {{ view.failedTransfers.toLocaleString() }} downloads have failed at least once.
          </template>
        </p>
      </section>

      <section aria-labelledby="funnel-title">
        <h2 id="funnel-title">By status</h2>
        <ul class="bars" aria-labelledby="funnel-title">
          <li v-for="row in funnel" :key="row.label">
            <span class="bar-label">{{ row.label }}</span>
            <span class="track" aria-hidden="true">
              <span
                class="fill"
                :data-tone="row.tone"
                :style="{ width: `${width(row.count, funnelTop)}%` }"
              />
            </span>
            <span class="bar-count">{{ row.count.toLocaleString() }}</span>
            <span class="bar-share">{{ percent(row.count, view.accounting.total) }}</span>
          </li>
        </ul>
      </section>

      <section v-if="genres.length > 0" aria-labelledby="genres-title">
        <h2 id="genres-title">By genre</h2>
        <ul class="bars" aria-labelledby="genres-title">
          <li v-for="row in genres" :key="row.label">
            <span class="bar-label">{{ row.label }}</span>
            <span class="track" aria-hidden="true">
              <span class="fill" data-tone="ok" :style="{ width: `${row.width}%` }" />
            </span>
            <span class="bar-count">{{ row.inLibrary.toLocaleString() }}</span>
            <span class="bar-share">{{ row.share }} of {{ row.total.toLocaleString() }}</span>
          </li>
        </ul>
        <p class="note">
          The {{ genres.length }} biggest genres, with how many of each are already in the library. A release
          can carry more than one genre.
        </p>
      </section>

      <section v-if="enrichment.length > 0" aria-labelledby="enrichment-title">
        <h2 id="enrichment-title">Discogs enrichment</h2>
        <ul class="coverage" aria-labelledby="enrichment-title">
          <li v-for="row in enrichment" :key="row.label">
            <span class="bar-label">{{ row.label }}</span>
            <span class="track" aria-hidden="true">
              <span class="fill" data-tone="info" :style="{ width: `${row.width}%` }" />
            </span>
            <span class="bar-share">{{ row.share }}</span>
          </li>
        </ul>
        <p class="note">
          How many of the {{ view.enrichment.total.toLocaleString() }} releases have metadata filled in.
        </p>
      </section>

      <section v-if="failures.length > 0" aria-labelledby="failures-title">
        <h2 id="failures-title">Failed downloads</h2>
        <ul class="bars" aria-labelledby="failures-title">
          <li v-for="row in failures" :key="row.label">
            <span class="bar-label">{{ row.label }}</span>
            <span class="track" aria-hidden="true">
              <span class="fill" data-tone="bad" :style="{ width: `${width(row.count, failureTop)}%` }" />
            </span>
            <span class="bar-count">{{ row.count.toLocaleString() }}</span>
            <span class="bar-share">{{ row.count === 1 ? "release" : "releases" }}</span>
          </li>
        </ul>
        <p class="note">Releases that hit each failure at least once, across every attempt.</p>
      </section>

      <section v-if="scopes.length > 0" aria-labelledby="scopes-title">
        <h2 id="scopes-title">By list</h2>
        <ul class="scopes" aria-labelledby="scopes-title">
          <li v-for="row in scopes" :key="row.label">
            <span class="bar-label">{{ row.label }}</span>
            <span class="bar-count">{{ row.count.toLocaleString() }}</span>
            <span class="bar-share">{{ row.share }}</span>
          </li>
        </ul>
      </section>
    </template>
  </section>
</template>

<style scoped>
.statistics {
  display: grid;
  gap: var(--space-lg);
  align-content: start;
}

.statistics h2 {
  margin: 0 0 var(--space-sm);
  font-size: var(--font-size-title-3);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-title-3);
}

/* Four cards: the percentage is the headline, the count and the sentence under it say what it is a share of. */
.hero {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: var(--space-md);
  margin: 0;
  padding: 0;
  list-style: none;
}

.hero li {
  display: grid;
  gap: var(--space-2xs);
  padding: var(--space-lg) var(--space-xl);
  border: var(--border-hairline) solid var(--color-hairline);
  border-block-start-width: var(--focus-ring-width);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.hero li[data-tone="ok"] {
  border-block-start-color: var(--color-ok);
}

.hero li[data-tone="accent"] {
  border-block-start-color: var(--color-accent);
}

.hero li[data-tone="warn"] {
  border-block-start-color: var(--color-warn);
}

.hero li[data-tone="bad"] {
  border-block-start-color: var(--color-bad);
}

.hero-share {
  font-size: var(--font-size-title-1);
  font-weight: var(--font-weight-bold);
  font-variant-numeric: tabular-nums;
  line-height: var(--line-height-title-1);
}

.hero-label {
  font-weight: var(--font-weight-medium);
}

.hero-value {
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  font-variant-numeric: tabular-nums;
}

.hero-note {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
}

.bars,
.coverage,
.scopes {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.bars li {
  display: grid;
  grid-template-columns: minmax(7rem, 12rem) minmax(0, 1fr) 5rem 4.5rem;
  align-items: center;
  gap: var(--space-md);
  padding-block: var(--space-2xs);
  font-size: var(--font-size-callout);
}

.coverage li {
  display: grid;
  grid-template-columns: minmax(7rem, 12rem) minmax(0, 1fr) 4.5rem;
  align-items: center;
  gap: var(--space-md);
  padding-block: var(--space-2xs);
  font-size: var(--font-size-callout);
}

.scopes li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 5rem 4.5rem;
  align-items: baseline;
  gap: var(--space-md);
  padding-block: var(--space-2xs);
  font-size: var(--font-size-callout);
}

.bars li + li,
.coverage li + li,
.scopes li + li {
  border-block-start: var(--border-hairline) solid var(--color-line);
}

.bar-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The track is the whole; the fill is the part. Same rule for accounting, status, genre and failure bars. */
.track {
  display: block;
  height: var(--space-sm);
  overflow: hidden;
  border-radius: var(--radius-pill);
  background-color: var(--color-panel-3);
}

.fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background-color: var(--color-fg-3);
}

.fill[data-tone="ok"] {
  background-color: var(--color-ok);
}

.fill[data-tone="accent"] {
  background-color: var(--color-accent);
}

.fill[data-tone="warn"] {
  background-color: var(--color-warn);
}

.fill[data-tone="bad"] {
  background-color: var(--color-bad);
}

.fill[data-tone="info"] {
  background-color: var(--color-info);
}

.bar-count,
.bar-share {
  text-align: end;
  font-variant-numeric: tabular-nums;
}

.bar-count {
  font-weight: var(--font-weight-medium);
}

.bar-share {
  color: var(--color-fg-3);
}

.note {
  margin: var(--space-sm) 0 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}
</style>
