<script setup lang="ts">
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  DoughnutController,
  Legend,
  LinearScale,
  Tooltip,
  type ChartConfiguration,
  type TooltipItem,
} from "chart.js";
import { onMounted, onUnmounted, ref, shallowRef, watch } from "vue";

import { chartFontFamily, chartPalette } from "@/shared/charts/chart-theme";
import type { StatsChartDataset } from "@/shared/charts/stats-chart-types";

const props = withDefaults(
  defineProps<{
    type: "bar" | "doughnut";
    chartLabel: string;
    labels: string[];
    datasets: StatsChartDataset[];
    horizontal?: boolean;
    stacked?: boolean;
    height?: number;
  }>(),
  {
    horizontal: false,
    stacked: false,
    height: 280,
  },
);

Chart.register(
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  DoughnutController,
  ArcElement,
  Tooltip,
  Legend,
);

const canvasRef = ref<HTMLCanvasElement | null>(null);
const chart = shallowRef<Chart<"bar"> | Chart<"doughnut"> | null>(null);
const themeRevision = ref(0);
const mountedLayout = ref<string | null>(null);

const layoutKey = (): string =>
  [props.type, props.horizontal, props.stacked, themeRevision.value].map(String).join("|");

const bumpTheme = (): void => {
  themeRevision.value += 1;
};

let themeObserver: MutationObserver | null = null;
let colorSchemeQuery: MediaQueryList | null = null;

onMounted(() => {
  themeObserver = new MutationObserver(bumpTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  if (typeof window.matchMedia === "function") {
    colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
    colorSchemeQuery.addEventListener("change", bumpTheme);
  }
  buildChart();
});

onUnmounted(() => {
  themeObserver?.disconnect();
  colorSchemeQuery?.removeEventListener("change", bumpTheme);
  destroyChart();
});

const destroyChart = (): void => {
  chart.value?.destroy();
  chart.value = null;
};

const syncChartData = (): void => {
  const existing = chart.value;
  if (existing === null) return;
  existing.data.labels = [...props.labels];
  if (props.type === "doughnut") {
    const set = props.datasets[0];
    if (set === undefined) return;
    const doughnut = existing.data.datasets[0];
    if (doughnut !== undefined) {
      doughnut.data = [...set.data];
      doughnut.backgroundColor = [...set.colors];
    }
  } else {
    existing.data.datasets = props.datasets.map((set) => ({
      label: set.label,
      data: [...set.data],
      backgroundColor: [...set.colors],
      borderWidth: 0,
      borderRadius: 4,
      maxBarThickness: props.horizontal ? 22 : 48,
    }));
  }
  existing.update("none");
};

const buildChart = (): void => {
  const canvas = canvasRef.value;
  if (canvas === null || props.labels.length === 0) return;

  destroyChart();

  const palette = chartPalette();
  const font = chartFontFamily();

  const legend = {
    position: "bottom" as const,
    labels: {
      color: palette.fg,
      font: { family: font, size: 12 },
      boxWidth: 10,
      boxHeight: 10,
      usePointStyle: true,
    },
  };

  const tooltipBase = {
    titleFont: { family: font, size: 12 },
    bodyFont: { family: font, size: 12 },
  };

  const tooltipValue = (item: TooltipItem<"bar" | "doughnut">): string => {
    const value = typeof item.raw === "number" ? item.raw : 0;
    const label = item.dataset.label;
    if (label === undefined) {
      return value.toLocaleString();
    }
    return `${label}: ${value.toLocaleString()}`;
  };

  const doughnutTooltipLabel = (item: TooltipItem<"doughnut">): string => tooltipValue(item);

  const barTooltipLabel = (item: TooltipItem<"bar">): string => tooltipValue(item);

  if (props.type === "doughnut") {
    const set = props.datasets[0];
    if (set === undefined) return;
    const config: ChartConfiguration<"doughnut"> = {
      type: "doughnut",
      data: {
        labels: props.labels,
        datasets: [
          {
            label: set.label,
            data: set.data,
            backgroundColor: set.colors,
            borderColor: palette.panel,
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 280 },
        cutout: "58%",
        plugins: {
          legend,
          tooltip: { ...tooltipBase, callbacks: { label: doughnutTooltipLabel } },
        },
      },
    };
    chart.value = new Chart(canvas, config);
    return;
  }

  const valueAxisGrace = "8%";

  const config: ChartConfiguration<"bar"> = {
    type: "bar",
    data: {
      labels: props.labels,
      datasets: props.datasets.map((set) => ({
        label: set.label,
        data: set.data,
        backgroundColor: set.colors,
        borderWidth: 0,
        borderRadius: 4,
        maxBarThickness: props.horizontal ? 22 : 48,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 280 },
      indexAxis: props.horizontal ? "y" : "x",
      layout: {
        padding: { left: 0, top: 0, bottom: 0, right: props.horizontal ? 6 : 0 },
      },
      plugins: {
        legend,
        tooltip: { ...tooltipBase, callbacks: { label: barTooltipLabel } },
      },
      scales: {
        x: {
          stacked: props.stacked,
          grace: props.horizontal ? valueAxisGrace : undefined,
          ticks: { color: palette.muted, font: { family: font, size: 11 } },
          grid: { color: palette.grid },
          border: { display: false },
        },
        y: {
          stacked: props.stacked,
          grace: props.horizontal ? undefined : valueAxisGrace,
          ticks: {
            color: palette.muted,
            font: { family: font, size: 11 },
            autoSkip: props.horizontal ? false : true,
          },
          grid: { color: palette.grid },
          border: { display: false },
        },
      },
    },
  };
  chart.value = new Chart(canvas, config);
  mountedLayout.value = layoutKey();
};

watch(
  () => [layoutKey(), props.labels, props.datasets] as const,
  ([key]) => {
    if (chart.value !== null && mountedLayout.value === key) {
      syncChartData();
      return;
    }
    buildChart();
  },
  { deep: true },
);
</script>

<template>
  <div class="stats-chart" :style="{ height: `${height}px` }">
    <canvas ref="canvasRef" role="img" :aria-label="chartLabel" />
  </div>
</template>

<style scoped>
.stats-chart {
  position: relative;
  width: 100%;
  min-width: 0;
}

/* Chart.js writes an inline pixel width; the canvas must still yield to a narrower card than that. */
.stats-chart canvas {
  max-width: 100%;
}
</style>
