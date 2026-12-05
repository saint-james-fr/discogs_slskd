<script setup lang="ts">
import UiIcon from "./UiIcon.vue";

/**
 * Progress for a long wait. With `value` + `max`, the rail fills for real; without them it is the
 * indeterminate “still working” flame (search / first scan).
 */
const {
  label = "Searching Soulseek",
  detail,
  value,
  max,
  variant = "default",
} = defineProps<{
  label?: string;
  /** What is known so far (peers answered, file counts, …). */
  detail?: string | undefined;
  /** Finished units when the total is known. */
  value?: number | undefined;
  /** Total units when the total is known. */
  max?: number | undefined;
  /** `bar` is the row shape: the rail alone, labelled by the text beside it. */
  variant?: "default" | "bar";
}>();

const isDeterminate = (): boolean =>
  value !== undefined && max !== undefined && max > 0 && Number.isFinite(value) && Number.isFinite(max);

const percent = (): number => {
  if (!isDeterminate() || value === undefined || max === undefined) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round((value / max) * 100)));
};
</script>

<template>
  <div
    class="progress"
    :data-variant="variant"
    role="progressbar"
    :aria-label="label"
    :aria-valuemin="isDeterminate() ? 0 : undefined"
    :aria-valuemax="isDeterminate() ? max : undefined"
    :aria-valuenow="isDeterminate() ? value : undefined"
    :aria-valuetext="isDeterminate() ? `${String(percent())}%` : 'Working'"
  >
    <span class="rail" aria-hidden="true">
      <span
        class="flame"
        :class="{ determinate: isDeterminate() }"
        :style="isDeterminate() ? { width: `${String(percent())}%` } : undefined"
      />
    </span>
    <span v-if="variant === 'default'" class="label">
      <UiIcon name="flame" size="sm" />
      {{ label }}{{ isDeterminate() ? "" : "…" }}
      <span v-if="detail" class="detail">· {{ detail }}</span>
    </span>
  </div>
</template>

<style scoped>
.progress {
  display: grid;
  gap: var(--space-xs);
}

/* Row shape: just the rail, on one line with the text that names it. */
.progress[data-variant="bar"] {
  display: block;
  min-width: 0;
}

.rail {
  position: relative;
  display: block;
  height: 3px;
  overflow: hidden;
  border-radius: var(--radius-pill);
  background-color: var(--color-panel-2);
}

.flame {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  width: 38%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--color-accent-soft), var(--color-accent), var(--color-accent-soft));
  animation: sweep var(--duration-pulse) var(--ease-out) infinite alternate;
}

.flame.determinate {
  width: 0%;
  background: var(--color-accent);
  animation: none;
  transition: width var(--duration-fast) var(--ease-out);
}

.label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.detail {
  color: var(--color-fg-3);
}

@keyframes sweep {
  from {
    translate: -20% 0;
  }

  to {
    translate: 280% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .flame {
    width: 100%;
    animation: none;
    opacity: var(--opacity-dimmed);
  }

  .flame.determinate {
    opacity: 1;
  }
}
</style>
