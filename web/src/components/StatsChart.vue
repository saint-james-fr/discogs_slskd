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
} from "chart.js";
import { onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { useEventListener, useMutationObserver } from "@vueuse/core";

import { chartFontFamily, chartPalette } from "../charts/chart-theme.ts";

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

export type StatsChartDataset = {
  label: string;
  data: number[];
  colors: string[];
};

const props = withDefaults(
  defineProps<{
    type: "bar" | "doughnut";
    ariaLabel: string;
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

const canvasRef = ref<HTMLCanvasElement | null>(null);
const chart = shallowRef<Chart<"bar"> | Chart<"doughnut"> | null>(null);
const themeRevision = ref(0);

const bumpTheme = (): void => {
  themeRevision.value += 1;
};

useMutationObserver(document.documentElement, bumpTheme, {
  attributes: true,
  attributeFilter: ["data-theme"],
});

// System light/dark when Settings theme is "system" (no data-theme attribute).
useEventListener(
  typeof window === "undefined"
    ? null
    : window.matchMedia("(prefers-color-scheme: dark)"),
  "change",
  bumpTheme,
);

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

  const tooltip = {
    titleFont: { family: font, size: 12 },
    bodyFont: { family: font, size: 12 },
    callbacks: {
      label: (item: { dataset: { label?: string }; raw: unknown }) => {
        const value = typeof item.raw === "number" ? item.raw : 0;
        return `${item.dataset.label ?? ""}: ${value.toLocaleString()}`;
      },
    },
  };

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
        plugins: { legend, tooltip },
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
      plugins: { legend, tooltip },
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
};

watch(
  () => [props.type, props.labels, props.datasets, props.horizontal, props.stacked, themeRevision.value] as const,
  (next, prev) => {
    const typeChanged = prev !== undefined && next[0] !== prev[0];
    const layoutChanged =
      prev !== undefined &&
      (next[3] !== prev[3] || next[4] !== prev[4] || next[5] !== prev[5]);
    if (chart.value !== null && !typeChanged && !layoutChanged) {
      syncChartData();
      return;
    }
    buildChart();
  },
  { deep: true },
);

onMounted(buildChart);
onUnmounted(destroyChart);
</script>

<template>
  <div class="stats-chart" :style="{ height: `${height}px` }">
    <canvas ref="canvasRef" role="img" :aria-label="ariaLabel" />
  </div>
</template>

<style scoped>
.stats-chart {
  position: relative;
  width: 100%;
  min-width: 0;
}
</style>
