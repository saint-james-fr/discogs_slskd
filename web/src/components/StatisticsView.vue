<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useDebounceFn, useDocumentVisibility, useMutationObserver } from "@vueuse/core";

import { RELEASE_STATUS } from "../../../src/db/schema.ts";
import type { ReleaseStatus } from "../../../src/db/schema.ts";
import {
  NO_GENRE_LABEL,
  type StatisticsSnapshot,
} from "../../../src/statistics/build-statistics-snapshot.ts";
import { failureReasonLabel } from "../../../src/releases/failure-reason.ts";
import { chartPalette } from "../charts/chart-theme.ts";
import { fetchStatistics } from "../api.ts";
import { errorMessageFor, tierLabelOf } from "../format.ts";
import { statisticsNavHref, type StatisticsNavTarget } from "../statistics-nav.ts";
import { useLiveSubscription } from "../live/use-live.ts";
import AppIcon from "./AppIcon.vue";
import StatsChart, { type StatsChartDataset } from "./StatsChart.vue";

const GENRE_CHART_LIMIT = 12;

const emit = defineEmits<{ navigate: [target: StatisticsNavTarget] }>();

const snapshot = ref<StatisticsSnapshot | null>(null);
const errorMessage = ref<string | null>(null);
const themeRevision = ref(0);

useMutationObserver(
  document.documentElement,
  () => {
    themeRevision.value += 1;
  },
  { attributes: true, attributeFilter: ["data-theme"] },
);

const load = async (): Promise<void> => {
  try {
    snapshot.value = await fetchStatistics();
    errorMessage.value = null;
  } catch (error) {
    errorMessage.value = errorMessageFor(error);
  }
};

const reloadSoon = useDebounceFn(load, 150, { maxWait: 500 });
useLiveSubscription(["collection", "release"], () => void reloadSoon(), () => void reloadSoon());

const visibility = useDocumentVisibility();
watch(visibility, (state) => {
  if (state === "visible") void load();
});
onMounted(load);

const enrichment = computed(() => snapshot.value?.enrichment ?? null);
const rates = computed(() => snapshot.value?.rates ?? null);
const funnel = computed(() => snapshot.value?.funnel ?? null);
const accounting = computed(() => snapshot.value?.accounting ?? null);
const genres = computed(() => snapshot.value?.genres ?? []);
const failures = computed(() => snapshot.value?.failures ?? null);
const qualityTiers = computed(() => snapshot.value?.qualityTiers ?? []);
const ungenredTotal = computed(() => snapshot.value?.ungenredTotal ?? 0);

const FUNNEL_ORDER: ReleaseStatus[] = [
  RELEASE_STATUS.not_searched,
  RELEASE_STATUS.search_queued,
  RELEASE_STATUS.searching,
  RELEASE_STATUS.candidates_found,
  RELEASE_STATUS.queued,
  RELEASE_STATUS.downloading,
  RELEASE_STATUS.downloaded,
  RELEASE_STATUS.no_good_match,
  RELEASE_STATUS.failed,
];

const STATUS_LABELS: Record<ReleaseStatus, string> = {
  not_searched: "Not searched",
  search_queued: "Search queued",
  searching: "Searching",
  candidates_found: "Candidates found",
  queued: "Download queued",
  downloading: "Downloading",
  downloaded: "Downloaded",
  no_good_match: "No good match",
  failed: "Failed",
};

const statusColor = (status: ReleaseStatus, palette: ReturnType<typeof chartPalette>): string => {
  switch (status) {
    case RELEASE_STATUS.downloaded:
      return palette.ok;
    case RELEASE_STATUS.failed:
      return palette.bad;
    case RELEASE_STATUS.no_good_match:
      return palette.warn;
    case RELEASE_STATUS.not_searched:
      return palette.muted;
    case RELEASE_STATUS.candidates_found:
      return palette.info;
    default:
      return palette.accent;
  }
};

const truncateLabel = (label: string, max = 22): string =>
  label.length > max ? `${label.slice(0, max - 1)}…` : label;

const follow = (target: StatisticsNavTarget) => (event: Event) => {
  event.preventDefault();
  emit("navigate", target);
};

const formatCollectionPct = (count: number, pctValue: number): string => {
  if (count === 0) return "0%";
  if (pctValue === 0) return "<0.1%";
  return `${pctValue}%`;
};

const huntedOutcomeSub = (count: number, collectionPct: number, huntedPct: number): string => {
  const base = `${count.toLocaleString()} ${count === 1 ? "release" : "releases"}`;
  if (count === 0) return base;
  const ofCollection = formatCollectionPct(count, collectionPct);
  if (huntedPct === 0) return `${base} · ${ofCollection} of collection`;
  return `${base} · ${ofCollection} of collection · ${huntedPct}% of hunted`;
};

const palette = (): ReturnType<typeof chartPalette> => {
  void themeRevision.value;
  return chartPalette();
};

const collectionChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const rows = funnel.value;
  if (rows === null) return null;
  const inProgress =
    rows.search_queued +
    rows.searching +
    rows.candidates_found +
    rows.queued +
    rows.downloading;
  const data = [
    rows.downloaded,
    inProgress,
    rows.not_searched,
    rows.no_good_match,
    rows.failed,
  ];
  if (data.every((count) => count === 0)) return null;
  const colors = palette();
  return {
    labels: ["In library", "In progress", "Not searched", "No match", "Failed"],
    datasets: [
      {
        label: "Releases",
        data,
        colors: [colors.ok, colors.accent, colors.muted, colors.warn, colors.bad],
      },
    ],
  };
});

const funnelChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const rows = funnel.value;
  if (rows === null) return null;
  const items = FUNNEL_ORDER.map((status) => ({
    status,
    label: STATUS_LABELS[status],
    count: rows[status],
  })).filter((item) => item.count > 0);
  if (items.length === 0) return null;
  const colors = palette();
  return {
    labels: items.map((item) => item.label),
    datasets: [
      {
        label: "Releases",
        data: items.map((item) => item.count),
        colors: items.map((item) => statusColor(item.status, colors)),
      },
    ],
  };
});

const genreChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const rows = genres.value
    .filter((row) => row.genre !== NO_GENRE_LABEL)
    .slice(0, GENRE_CHART_LIMIT);
  if (rows.length === 0) return null;
  const colors = palette();
  const fill = (value: string): string[] => rows.map(() => value);
  return {
    labels: rows.map((row) => truncateLabel(row.genre)),
    datasets: [
      { label: "In library", data: rows.map((row) => row.downloaded), colors: fill(colors.ok) },
      { label: "In progress", data: rows.map((row) => row.inProgress), colors: fill(colors.accent) },
      { label: "Failed", data: rows.map((row) => row.failed), colors: fill(colors.bad) },
      { label: "No match", data: rows.map((row) => row.noGoodMatch), colors: fill(colors.warn) },
      { label: "Not searched", data: rows.map((row) => row.notSearched), colors: fill(colors.muted) },
    ],
  };
});

const enrichmentChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const info = enrichment.value;
  if (info === null || info.total === 0) return null;
  const colors = palette();
  return {
    labels: ["Genres", "Cover art", "Discogs sync"],
    datasets: [
      {
        label: "Releases",
        data: [info.withGenres, info.withCover, info.syncedFromDiscogs],
        colors: [colors.info, colors.accent, colors.ok],
      },
    ],
  };
});

const failureChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const info = failures.value;
  if (info === null || info.byReason.length === 0) return null;
  const colors = palette();
  return {
    labels: info.byReason.map((row) => truncateLabel(failureReasonLabel(row.reason), 28)),
    datasets: [
      {
        label: "Releases",
        data: info.byReason.map((row) => row.count),
        colors: info.byReason.map(() => colors.bad),
      },
    ],
  };
});

const qualityChart = computed((): { labels: string[]; datasets: StatsChartDataset[] } | null => {
  const rows = qualityTiers.value;
  if (rows.length === 0) return null;
  const colors = palette();
  const tierColors = [colors.ok, colors.accent, colors.info, colors.warn, colors.muted, colors.fg];
  return {
    labels: rows.map((row) => tierLabelOf(row.tier)),
    datasets: [
      {
        label: "Downloads",
        data: rows.map((row) => row.count),
        colors: rows.map((_row, index) => tierColors[index % tierColors.length] ?? colors.accent),
      },
    ],
  };
});
</script>

<template>
  <article class="stats-main page-surface">
    <p v-if="errorMessage" class="stats-error" role="alert">{{ errorMessage }}</p>

    <template v-else-if="enrichment !== null && rates !== null">
      <section class="stats-section">
        <div class="hero-grid">
          <div class="hero-card accent">
            <span class="hero-value">{{ formatCollectionPct(rates.downloadedCount, rates.downloadedPct) }}</span>
            <span class="hero-label">In library</span>
            <span class="hero-sub">
              {{ rates.downloadedCount.toLocaleString() }} of {{ enrichment.total.toLocaleString() }} in collection
            </span>
          </div>
          <div class="hero-card">
            <span class="hero-value">{{ formatCollectionPct(rates.huntedCount, rates.huntedPct) }}</span>
            <span class="hero-label">Hunted at least once</span>
            <span class="hero-sub">{{ rates.huntedCount.toLocaleString() }} releases past “not searched”</span>
          </div>
          <div class="hero-card">
            <span class="hero-value">{{ rates.failedCount.toLocaleString() }}</span>
            <span class="hero-label">Failed</span>
            <span class="hero-sub">
              {{ huntedOutcomeSub(rates.failedCount, rates.failedPct, rates.failedOfHuntedPct) }}
            </span>
          </div>
          <div class="hero-card">
            <span class="hero-value">{{ rates.noGoodMatchCount.toLocaleString() }}</span>
            <span class="hero-label">No good match</span>
            <span class="hero-sub">
              {{ huntedOutcomeSub(rates.noGoodMatchCount, rates.noMatchPct, rates.noMatchOfHuntedPct) }}
            </span>
          </div>
        </div>
        <p class="stats-note muted">
          Top-line percentages are shares of your whole collection (unhunted releases dilute them).
          Failed and no-match cards also show % of hunted releases. They count only terminal statuses — not
          “Needs you” items still waiting on a pick or retry.
          <template v-if="ungenredTotal > 0">
            · {{ ungenredTotal.toLocaleString() }} releases have no genre until Discogs enrichment runs
          </template>
        </p>
        <p v-if="accounting !== null" class="stats-identity">
          <strong>Where every release is:</strong>
          {{ accounting.inLibrary.toLocaleString() }} in library ·
          {{ accounting.searchedNoMatch.toLocaleString() }} searched with no match ·
          {{ accounting.waitingOnYou.toLocaleString() }} waiting on you ·
          {{ accounting.notHunted.toLocaleString() }} never hunted<template
            v-if="accounting.working > 0"
          > · {{ accounting.working.toLocaleString() }} working now</template>
          <span class="muted"> — {{ accounting.total.toLocaleString() }} in the collection.</span>
          <template v-if="accounting.searchedNoMatch > 0">
            <br /><span class="muted">
              The {{ accounting.searchedNoMatch.toLocaleString() }} searched-with-no-match records are not in your
              library and need nothing from you; they are listed under Needs you → Searched, no match.
            </span>
          </template>
        </p>
      </section>

      <div class="chart-grid">
        <section v-if="collectionChart !== null" class="stats-section chart-card">
          <h2><AppIcon name="chart" /> Collection overview</h2>
          <StatsChart
            type="doughnut"
            ariaLabel="Share of the collection by outcome"
            :labels="collectionChart.labels"
            :datasets="collectionChart.datasets"
            :height="300"
          />
        </section>

        <section v-if="enrichmentChart !== null" class="stats-section chart-card">
          <h2><AppIcon name="link" /> Enrichment</h2>
          <p class="stats-note muted">How many collection releases have metadata filled in.</p>
          <StatsChart
            type="bar"
            ariaLabel="Enrichment coverage"
            :labels="enrichmentChart.labels"
            :datasets="enrichmentChart.datasets"
            :height="260"
          />
        </section>
      </div>

      <section v-if="funnelChart !== null" class="stats-section chart-card-wide">
        <h2><AppIcon name="library" /> Status funnel</h2>
        <p class="stats-note muted">
          Each bar is a release status. Use
          <a
            class="stats-link"
            :href="statisticsNavHref({ kind: 'library', status: 'all' })"
            @click="follow({ kind: 'library', status: 'all' })"
          >the library filters</a>
          to drill into a slice.
        </p>
        <StatsChart
          type="bar"
          ariaLabel="Releases by status"
          :labels="funnelChart.labels"
          :datasets="funnelChart.datasets"
          :height="Math.max(220, funnelChart.labels.length * 36)"
        />
      </section>

      <section v-if="genreChart !== null" class="stats-section chart-card-wide">
        <h2><AppIcon name="music" /> By genre</h2>
        <p class="stats-note muted">
          Top {{ GENRE_CHART_LIMIT }} genres by collection size. Stacks show how many releases in each genre are
          already in your library vs still hunting or stuck.
        </p>
        <StatsChart
          type="bar"
          horizontal
          stacked
          ariaLabel="Genre breakdown stacked by outcome"
          :labels="genreChart.labels"
          :datasets="genreChart.datasets"
          :height="Math.max(280, genreChart.labels.length * 32)"
        />
      </section>

      <div class="chart-grid">
        <section v-if="failureChart !== null" class="stats-section chart-card">
          <h2><AppIcon name="alert" /> Failures</h2>
          <p v-if="failures !== null" class="stats-note muted">
            {{ failures.downloadErrors.toLocaleString() }} download errors ·
            {{ failures.searchErrors.toLocaleString() }} search errors
          </p>
          <StatsChart
            type="bar"
            horizontal
            ariaLabel="Failed releases by reason"
            :labels="failureChart.labels"
            :datasets="failureChart.datasets"
            :height="Math.max(220, failureChart.labels.length * 30)"
          />
        </section>

        <section v-if="qualityChart !== null" class="stats-section chart-card">
          <h2><AppIcon name="download" /> Download quality</h2>
          <p class="stats-note muted">Chosen source tier for downloaded releases.</p>
          <StatsChart
            type="doughnut"
            ariaLabel="Download quality tiers"
            :labels="qualityChart.labels"
            :datasets="qualityChart.datasets"
            :height="280"
          />
        </section>
      </div>
    </template>
  </article>
</template>

<style scoped>
.stats-main {
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.chart-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  gap: 20px;
  align-items: start;
}

.chart-card,
.chart-card-wide {
  border: 0.5px solid var(--hairline);
  border-radius: var(--r-md);
  background: var(--panel);
  box-shadow: var(--shadow-sm);
  padding: 14px 16px 10px;
}

.chart-card-wide {
  width: 100%;
}

.stats-section h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 17px;
  font-weight: 600;
}

.stats-section h2 :deep(svg) {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--accent-text);
}

.stats-note {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.45;
}

.stats-note:last-child {
  margin-bottom: 0;
}

/* The accounting identity: one sentence that closes the gap between "hunted" and "in library". */
.stats-identity {
  margin: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--hairline);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--panel-2) 70%, transparent);
  font-size: 13px;
  line-height: 1.5;
}

.stats-error {
  color: var(--danger-text);
  font-size: 14px;
}

.hero-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 10px;
}

.hero-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--surface-1);
}

.hero-card.accent {
  border-color: color-mix(in srgb, var(--accent-text) 35%, var(--border));
}

.hero-value {
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.hero-label {
  font-size: 13px;
  font-weight: 600;
}

.hero-sub {
  font-size: 12px;
  color: var(--fg-2);
}

.stats-link {
  color: var(--fg);
  font-weight: 600;
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--accent-text) 50%, transparent);
  text-underline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .stats-link:hover {
    color: var(--accent-text);
  }
}
</style>
