<script setup lang="ts">
import { computed } from "vue";

import type { TrackBarLegendItem, TrackBarSegment } from "./track-bar";

const props = defineProps<{
  /** One entry per painted bucket; zero values draw nothing. */
  segments: readonly TrackBarSegment[];
  /** Every track of the release, including the ones the bar leaves unpainted (unwanted, skipped). */
  total: number;
  /** What the bar says, for screen readers. The hover legend repeats it with counts. */
  label: string;
  /** The hover legend's lines, one per category the release actually has. Empty means no hover panel at all. */
  legend: readonly TrackBarLegendItem[];
}>();

const drawn = computed(() => props.segments.filter((segment) => segment.value > 0));

const width = (value: number): string => (props.total > 0 ? `${String((value / props.total) * 100)}%` : "0%");
</script>

<template>
  <span class="track-bar-wrap">
    <span class="track-bar" role="img" :aria-label="label" :data-empty="drawn.length === 0 ? '' : undefined">
      <span
        v-for="segment in drawn"
        :key="segment.tone"
        class="segment"
        :data-tone="segment.tone"
        :style="{ width: width(segment.value) }"
      />
    </span>
    <span v-if="legend.length > 0" class="legend" role="tooltip" aria-hidden="true">
      <span v-for="item in legend" :key="item.tone" class="legend-row">
        <span class="swatch" :data-tone="item.tone" />
        <span class="legend-count">{{ item.value }}</span>
        <span class="legend-name">{{ item.label }}</span>
      </span>
    </span>
  </span>
</template>

<style scoped>
/* A quiet rail on the row's surface; the fill is the whole signal, so no border or shadow competes with it. */
.track-bar-wrap {
  position: relative;
  display: inline-flex;
  inline-size: 100%;
  max-inline-size: 200px;
}

.track-bar {
  display: flex;
  inline-size: 100%;
  block-size: 6px;
  overflow: hidden;
  border-radius: var(--radius-pill);
  background-color: var(--color-panel-3);
}

.segment {
  block-size: 100%;
  transition: inline-size var(--duration-fast) var(--ease-out);
}

/* Done: the same green the app uses for a filed track. */
.segment[data-tone="filed"] {
  background-color: var(--color-ok);
}

/* Found above the floor, ready to take: the done green, dimmed, so "green but not solid" reads as nearly there. */
.segment[data-tone="found"] {
  background-color: var(--color-ok);
  opacity: var(--opacity-dimmed);
}

/* Moving: the accent is the colour "Downloading" already wears. */
.segment[data-tone="downloading"] {
  background-color: var(--color-accent);
}

/* Left to find: below the floor, or no source at all. Orange is the quality-below tone, not the warn yellow. */
.segment[data-tone="remaining"] {
  background-color: var(--color-quality-below);
}

/* The hover legend: a native-looking panel above the bar, three columns, never in the way of the row's click. */
.legend {
  position: absolute;
  inset-block-end: calc(100% + var(--space-sm));
  inset-inline-end: 0;
  z-index: var(--z-overlay);
  display: grid;
  gap: var(--space-2xs);
  padding: var(--space-sm) var(--space-md);
  border: var(--border-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
  color: var(--color-fg-2);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  translate: 0 var(--space-2xs);
  transition:
    opacity var(--duration-fast) var(--ease-out),
    translate var(--duration-fast) var(--ease-out);
}

.track-bar-wrap:hover > .legend,
.track-bar-wrap:focus-within > .legend {
  opacity: 1;
  translate: 0 0;
}

.legend-row {
  display: grid;
  grid-template-columns: auto auto 1fr;
  align-items: center;
  gap: var(--space-md);
}

.swatch {
  inline-size: 8px;
  block-size: 8px;
  border-radius: var(--radius-xs);
}

.swatch[data-tone="filed"] {
  background-color: var(--color-ok);
}

.swatch[data-tone="found"] {
  background-color: var(--color-ok);
  opacity: var(--opacity-dimmed);
}

.swatch[data-tone="downloading"] {
  background-color: var(--color-accent);
}

.swatch[data-tone="remaining"] {
  background-color: var(--color-quality-below);
}

.swatch[data-tone="unwanted"] {
  border: var(--border-hairline) solid var(--color-hairline-strong);
  background-color: var(--color-panel-3);
}

.legend-count {
  min-inline-size: 2ch;
  color: var(--color-fg);
  font-variant-numeric: tabular-nums;
  font-weight: var(--font-weight-medium);
  text-align: end;
}

/* Touch has no hover: below the shell breakpoint the legend sits inline under the rail, so the counts a desktop reader
   gets by hovering are still on the row. */
@media (width < 56.25rem) {
  .track-bar-wrap {
    display: grid;
    gap: var(--space-2xs);
    max-inline-size: none;
  }

  .track-bar {
    max-inline-size: 200px;
  }

  .legend {
    position: static;
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2xs) var(--space-sm);
    padding: 0;
    border: 0;
    background: none;
    box-shadow: none;
    opacity: 1;
    translate: none;
    white-space: normal;
  }

  .legend-row {
    display: inline-flex;
    gap: var(--space-2xs);
  }
}
</style>
