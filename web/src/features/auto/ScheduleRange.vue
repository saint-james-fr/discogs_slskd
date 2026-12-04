<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";

import { clockTime } from "./auto-text";

type Range = { start: number; end: number };

/** Fifteen-minute stops read as hours without making the handles feel sticky. */
const STEP = 30;
const TOTAL = 24 * 60;
const TICKS = [0, 6, 12, 18, 24] as const;

const model = defineModel<Range>({ required: true });

const rail = ref<HTMLElement | null>(null);
const dragging = ref<"start" | "end" | null>(null);

const percent = (minutes: number) => (minutes / TOTAL) * 100;
const startPercent = computed(() => percent(model.value.start));
const endPercent = computed(() => percent(model.value.end));

/** One bar when the range is inside the day; two when it crosses midnight. */
const segments = computed(() => {
  const { start, end } = model.value;
  if (start === 0 && end === TOTAL) {
    return [{ left: 0, width: 100 }];
  }
  if (end < start) {
    return [
      { left: percent(start), width: percent(TOTAL - start) },
      { left: 0, width: percent(end) },
    ];
  }
  return [{ left: percent(start), width: percent(end - start) }];
});

const clamp = (minutes: number) => Math.min(TOTAL, Math.max(0, Math.round(minutes / STEP) * STEP));

const sync = (which: "start" | "end", minutes: number) => {
  const snapped = clamp(minutes);
  let start = model.value.start;
  let end = model.value.end;
  if (which === "start") {
    // The start never reaches midnight: 23:30 is the latest start, and 24:00 is the end.
    start = Math.min(TOTAL - STEP, snapped);
  } else {
    end = Math.max(STEP, snapped);
  }
  // Equal ends are the schedule's "all day"; a zero-length custom window would silently become that.
  if (start === end) {
    if (which === "start") {
      end = Math.min(TOTAL, start + STEP);
    } else {
      start = Math.max(0, end - STEP);
    }
  }
  if (start !== model.value.start || end !== model.value.end) {
    model.value = { start, end };
  }
};

const minutesAt = (clientX: number) => {
  const rect = rail.value?.getBoundingClientRect();
  if (!rect || rect.width === 0) {
    return 0;
  }
  return clamp(((clientX - rect.left) / rect.width) * TOTAL);
};

const onMove = (event: PointerEvent) => {
  if (dragging.value !== null) {
    sync(dragging.value, minutesAt(event.clientX));
  }
};

const stop = () => {
  dragging.value = null;
  window.removeEventListener("pointermove", onMove);
  window.removeEventListener("pointerup", stop);
  window.removeEventListener("pointercancel", stop);
};

const begin = (which: "start" | "end", event: PointerEvent) => {
  if (event.button !== 0) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  (event.currentTarget as Element | null)?.setPointerCapture(event.pointerId);
  dragging.value = which;
  sync(which, minutesAt(event.clientX));
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
};

const onRail = (event: PointerEvent) => {
  const minutes = minutesAt(event.clientX);
  const which: "start" | "end" =
    Math.abs(minutes - model.value.start) <= Math.abs(model.value.end - minutes) ? "start" : "end";
  begin(which, event);
};

const onKey = (which: "start" | "end", event: KeyboardEvent) => {
  const current = which === "start" ? model.value.start : model.value.end;
  let next: number;
  switch (event.key) {
    case "ArrowRight":
    case "ArrowUp":
      next = current + STEP;
      break;
    case "ArrowLeft":
    case "ArrowDown":
      next = current - STEP;
      break;
    case "PageUp":
      next = current + 60;
      break;
    case "PageDown":
      next = current - 60;
      break;
    case "Home":
      next = which === "start" ? 0 : STEP;
      break;
    case "End":
      next = which === "start" ? TOTAL - STEP : TOTAL;
      break;
    default:
      return;
  }
  event.preventDefault();
  sync(which, next);
};

onBeforeUnmount(stop);
</script>

<template>
  <div class="range" :data-dragging="dragging === null ? undefined : dragging">
    <div ref="rail" class="rail" @pointerdown="onRail">
      <div class="track" aria-hidden="true" />
      <div
        v-for="(segment, index) in segments"
        :key="index"
        class="fill"
        aria-hidden="true"
        :style="{ insetInlineStart: `${String(segment.left)}%`, width: `${String(segment.width)}%` }"
      />
      <button
        type="button"
        class="handle"
        role="slider"
        aria-label="Start time"
        aria-orientation="horizontal"
        :aria-valuemin="0"
        :aria-valuemax="TOTAL"
        :aria-valuenow="model.start"
        :aria-valuetext="clockTime(model.start)"
        :style="{ insetInlineStart: `${String(startPercent)}%` }"
        @pointerdown="begin('start', $event)"
        @keydown="onKey('start', $event)"
      />
      <button
        type="button"
        class="handle"
        role="slider"
        aria-label="End time"
        aria-orientation="horizontal"
        :aria-valuemin="0"
        :aria-valuemax="TOTAL"
        :aria-valuenow="model.end"
        :aria-valuetext="clockTime(model.end)"
        :style="{ insetInlineStart: `${String(endPercent)}%` }"
        @pointerdown="begin('end', $event)"
        @keydown="onKey('end', $event)"
      />
    </div>
    <div class="ticks" aria-hidden="true">
      <span v-for="hour in TICKS" :key="hour">{{ clockTime(hour * 60) }}</span>
    </div>
  </div>
</template>

<style scoped>
.range {
  display: grid;
  gap: var(--space-xs);
  user-select: none;
}

.rail {
  position: relative;
  height: 36px;
  margin-inline: var(--space-lg);
  cursor: pointer;
  touch-action: none;
}

.track,
.fill {
  position: absolute;
  inset-block-start: 50%;
  height: 4px;
  border-radius: var(--radius-pill);
  translate: 0 -50%;
}

.track {
  inset-inline: 0;
  background-color: var(--color-panel-3);
  box-shadow: var(--shadow-inset);
}

.fill {
  background-color: var(--color-accent);
}

.handle {
  position: absolute;
  inset-block-start: 50%;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-pill);
  background-color: transparent;
  transform: translate(-50%, -50%);
  cursor: grab;
  touch-action: none;
}

.handle::after {
  position: absolute;
  inset: 7px;
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-pill);
  background-color: var(--color-knob);
  box-shadow: var(--shadow-sm);
  content: "";
  transition: transform var(--duration-fast) var(--ease-out);
}

.handle:hover::after {
  transform: scale(1.06);
}

.handle:active {
  cursor: grabbing;
}

.handle:active::after {
  transform: scale(1.12);
}

.handle:focus-visible {
  outline: none;
}

.handle:focus-visible::after {
  outline: var(--focus-ring-width) solid var(--color-focus);
  outline-offset: var(--focus-ring-offset);
}

.range[data-dragging] .handle::after {
  transition: none;
}

@media (width < 56.25rem) {
  .rail {
    height: var(--size-tap);
  }

  .handle {
    width: var(--size-tap);
    height: var(--size-tap);
  }
}

.ticks {
  display: flex;
  justify-content: space-between;
  padding-inline: var(--space-lg);
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
  font-variant-numeric: tabular-nums;
}
</style>
