<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";

import { chartPalette } from "@/shared/charts/chart-theme";
import { commands } from "@/shared/ipc";
import { releaseStatus } from "@/shared/release-status";
import type { PillTone } from "@/shared/ui/UiPill.vue";
import type { StatsChartDataset } from "@/shared/charts/stats-chart-types";
import StatsChart from "@/shared/ui/StatsChart.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

const GENRE_CHART_LIMIT = 12;

const stats = useQuery({
  queryKey: ["statistics"] as const,
  queryFn: () => commands.getStatistics(),
});

const view = computed(() => stats.data.value);
const total = computed(() => view.value?.accounting.total ?? 0);

const percent = (value: number, of: number) =>
  of === 0 ? "0%" : `${String(Math.round((value / of) * 100))}%`;

const palette = (): ReturnType<typeof chartPalette> => chartPalette();

const toneColor = (tone: PillTone, colors: ReturnType<typeof chartPalette>): string => {
  switch (tone) {
    case "ok":
      return colors.ok;
    case "accent":
      return colors.accent;
    case "warn":
      return colors.warn;
    case "bad":
      return colors.bad;
    case "info":
      return colors.info;
    default:
      return colors.muted;
  }
};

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
    },
    {
      label: "Hunted at least once",
      value: searched,
      share: percent(searched, accounting.total),
      note: `${searched.toLocaleString()} releases searched`,
    },
    {
      label: "Searched, no source",
      value: accounting.searchedNoMatch,
      share: percent(accounting.searchedNoMatch, searched),
      note:
        searched === 0
          ? "nothing hunted yet"
          : `${percent(accounting.searchedNoMatch, searched)} of hunted releases`,
    },
    {
      label: "Waiting on you",
      value: accounting.waitingOnYou,
      share: percent(accounting.waitingOnYou, accounting.total),
      note: "no tracklist, skipped, or a source to take",
    },
  ];
});

const collectionChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const accounting = view.value?.accounting;
  if (!accounting || accounting.total === 0) return null;
  const data = [
    accounting.inLibrary,
    accounting.working,
    accounting.notHunted,
    accounting.searchedNoMatch,
    accounting.waitingOnYou,
  ];
  if (data.every((count) => count === 0)) return null;
  const colors = palette();
  return {
    labels: ["In library", "Working", "Never hunted", "No source", "Waiting on you"],
    datasets: [
      {
        label: "Releases",
        data,
        colors: [colors.ok, colors.accent, colors.muted, colors.warn, colors.bad],
      },
    ],
  };
});

const enrichmentChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const info = view.value?.enrichment;
  if (!info || info.total === 0) return null;
  const colors = palette();
  return {
    labels: ["Genres and styles", "Cover art", "Discogs link"],
    datasets: [
      {
        label: "Releases",
        data: [info.withGenres, info.withCover, info.withDiscogs],
        colors: [colors.info, colors.accent, colors.ok],
      },
    ],
  };
});

const funnelChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const rows = view.value?.funnel ?? [];
  const items = rows
    .filter((row) => row.count > 0)
    .map((row) => {
      const known = Object.hasOwn(releaseStatus, row.status);
      const entry = known ? releaseStatus[row.status as keyof typeof releaseStatus] : null;
      return {
        label: entry?.label ?? row.status,
        tone: entry?.tone ?? ("neutral" as const),
        count: row.count,
      };
    });
  if (items.length === 0) return null;
  const colors = palette();
  return {
    labels: items.map((item) => item.label),
    datasets: [
      {
        label: "Releases",
        data: items.map((item) => item.count),
        colors: items.map((item) => toneColor(item.tone, colors)),
      },
    ],
  };
});

const truncateLabel = (label: string, max = 22): string =>
  label.length > max ? `${label.slice(0, max - 1)}…` : label;

const genreChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const rows = (view.value?.genres ?? []).slice(0, GENRE_CHART_LIMIT);
  if (rows.length === 0) return null;
  const colors = palette();
  const fill = (value: string): string[] => rows.map(() => value);
  return {
    labels: rows.map((row) => truncateLabel(row.genre)),
    datasets: [
      { label: "In library", data: rows.map((row) => row.inLibrary), colors: fill(colors.ok) },
      {
        label: "Not in library",
        data: rows.map((row) => Math.max(0, row.total - row.inLibrary)),
        colors: fill(colors.muted),
      },
    ],
  };
});

const failureChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const rows = view.value?.failures ?? [];
  if (rows.length === 0) return null;
  const colors = palette();
  return {
    labels: rows.map((row) => truncateLabel(FAILURE_LABELS[row.reason] ?? row.reason, 28)),
    datasets: [
      {
        label: "Releases",
        data: rows.map((row) => row.releases),
        colors: rows.map(() => colors.bad),
      },
    ],
  };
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
    <UiPageHeader
      eyebrow="Insights"
      title="Statistics"
      title-id="statistics-title"
      description="How the library is doing, at a glance."
    >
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
      <ul class="hero" aria-label="Collection at a glance">
        <li v-for="card in hero" :key="card.label">
          <span class="hero-share">{{ card.share }}</span>
          <span class="hero-label">{{ card.label }}</span>
          <span class="hero-value">{{ card.value.toLocaleString() }}</span>
          <span class="hero-note">{{ card.note }}</span>
        </li>
      </ul>

      <p class="note">
        {{ view.accounting.total.toLocaleString() }} releases in all.
        {{ view.filedTracks.toLocaleString() }} tracks filed.
        <template v-if="view.failedTransfers > 0">
          {{ view.failedTransfers.toLocaleString() }} downloads have failed at least once.
        </template>
      </p>

      <div class="chart-grid">
        <section v-if="collectionChart !== null" class="chart-panel">
          <h2><UiIcon name="chart" /> Collection overview</h2>
          <StatsChart
            type="doughnut"
            chart-label="Share of the collection by outcome"
            :labels="collectionChart.labels"
            :datasets="collectionChart.datasets"
            :height="300"
          />
        </section>

        <section v-if="enrichmentChart !== null" class="chart-panel">
          <h2><UiIcon name="link" /> Discogs enrichment</h2>
          <p class="section-note">
            How many of the {{ view.enrichment.total.toLocaleString() }} releases have metadata filled in.
          </p>
          <StatsChart
            type="bar"
            chart-label="Enrichment coverage"
            :labels="enrichmentChart.labels"
            :datasets="enrichmentChart.datasets"
            :height="300"
          />
        </section>
      </div>

      <div class="chart-grid">
        <section v-if="funnelChart !== null" class="chart-panel">
          <h2><UiIcon name="library" /> By status</h2>
          <StatsChart
            type="bar"
            chart-label="Releases by status"
            :labels="funnelChart.labels"
            :datasets="funnelChart.datasets"
            :height="Math.max(220, funnelChart.labels.length * 36)"
          />
        </section>

        <section v-if="failureChart !== null" class="chart-panel">
          <h2><UiIcon name="alert" /> Failed downloads</h2>
          <p class="section-note">Releases that hit each failure at least once, across every attempt.</p>
          <StatsChart
            type="bar"
            horizontal
            chart-label="Failed releases by reason"
            :labels="failureChart.labels"
            :datasets="failureChart.datasets"
            :height="Math.max(220, failureChart.labels.length * 30)"
          />
        </section>
      </div>

      <section v-if="genreChart !== null" class="chart-panel">
        <h2><UiIcon name="music" /> By genre</h2>
        <p class="section-note">
          Top {{ GENRE_CHART_LIMIT }} genres by collection size. Stacks show how many are already in your
          library. A release can carry more than one genre.
        </p>
        <StatsChart
          type="bar"
          horizontal
          stacked
          chart-label="Genre breakdown stacked by library coverage"
          :labels="genreChart.labels"
          :datasets="genreChart.datasets"
          :height="Math.max(280, genreChart.labels.length * 32)"
        />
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
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin: 0 0 var(--space-sm);
  font-size: var(--font-size-title-2);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-title-2);
}

.hero {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  align-items: stretch;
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
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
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

.chart-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
  align-items: stretch;
  gap: var(--space-lg);
}

.chart-panel {
  height: 100%;

  /* A canvas has a 300px intrinsic width; the card must be allowed to be narrower than it. */
  min-width: 0;

  /* One dashboard tile height (layout), so every row bottoms out on the same line. */
  min-height: 376px;
  padding: var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.chart-panel-wide {
  width: 100%;
}

.section-note {
  margin: 0 0 var(--space-sm);
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.scopes {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.scopes li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 5rem 4.5rem;
  align-items: baseline;
  gap: var(--space-md);
  padding-block: var(--space-2xs);
  font-size: var(--font-size-callout);
}

.scopes li + li {
  border-block-start: var(--border-hairline) solid var(--color-line);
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
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}
</style>
