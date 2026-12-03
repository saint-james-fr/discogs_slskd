<script setup lang="ts">
import { computed } from "vue";

import UiIcon from "@/shared/ui/UiIcon.vue";

const props = defineProps<{
  filed: number;
  wanted: number;
  sourceSubline: string | undefined;
  sources: number;
  sourcesTeaser: string | undefined;
  bestQuality: string;
  lastWhen: string | undefined;
  lastWhat: string | undefined;
  hunting: boolean;
  huntBusy: boolean;
  /** Skipped releases do not offer background hunt from the row. */
  skipped: boolean;
  /** `row` under the hero; `column` in the release page's side rail. */
  layout?: "row" | "column";
}>();

const emit = defineEmits<{
  openSources: [];
  hunt: [];
  stopHunt: [];
}>();

const filedPercent = computed(() =>
  props.wanted === 0 ? 0 : Math.round((props.filed / props.wanted) * 100),
);

const onHuntTile = () => {
  if (props.huntBusy || props.skipped) {
    return;
  }
  if (props.hunting) {
    emit("stopHunt");
  } else {
    emit("hunt");
  }
};

const sourcesSub = computed(() => {
  if (props.sources === 0) {
    return props.hunting ? "Searching…" : "Hunt to find folders";
  }
  return props.sourcesTeaser ?? "Open sources";
});
</script>

<template>
  <div
    class="metrics"
    :class="{ 'metrics-four': skipped || wanted === 0 }"
    :data-layout="layout ?? 'row'"
    aria-label="Where this release stands"
  >
    <article class="metric">
      <p class="label">In library</p>
      <p class="value">
        <template v-if="wanted > 0">
          {{ filed }}
          <span class="of">of {{ wanted }}</span>
        </template>
        <template v-else>—</template>
      </p>
      <p v-if="sourceSubline" class="sub">{{ sourceSubline }}</p>
      <div v-if="wanted > 0" class="meter" aria-hidden="true">
        <span class="fill" :style="{ width: `${filedPercent}%` }" />
      </div>
    </article>

    <button
      type="button"
      class="metric metric-action metric-sources"
      aria-label="Open sources"
      @click="emit('openSources')"
    >
      <p class="label">
        <UiIcon class="label-icon" name="list" size="sm" aria-hidden="true" />
        Sources
      </p>
      <p class="value">{{ sources }}</p>
      <p class="sub">{{ sourcesSub }}</p>
    </button>

    <article class="metric">
      <p class="label">Best quality</p>
      <p class="value">{{ bestQuality }}</p>
    </article>

    <article class="metric">
      <p class="label">Last search</p>
      <p class="value">{{ lastWhen ?? "Never" }}</p>
      <p v-if="lastWhat" class="sub">{{ lastWhat }}</p>
    </article>

    <button
      v-if="!skipped && wanted > 0"
      type="button"
      class="metric metric-hunt"
      :class="{ 'is-hunting': hunting }"
      :disabled="huntBusy"
      :aria-busy="huntBusy"
      :aria-label="hunting ? 'Stop hunting' : 'Start hunting'"
      @click="onHuntTile"
    >
      <span class="hunt-icon" aria-hidden="true">
        <UiIcon :name="hunting ? 'pause' : 'play'" size="md" />
      </span>
      <p class="value">{{ hunting ? "Hunting" : "Hunt" }}</p>
    </button>
  </div>
</template>

<style scoped>
.metrics {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: var(--space-md);
}

.metrics-four {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.metric {
  display: grid;
  align-content: start;
  gap: var(--space-xs);
  padding: var(--space-md) var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  font: inherit;
  color: inherit;
  text-align: start;
}

.metric-action {
  cursor: pointer;
}

.metric-action:hover {
  border-color: var(--color-accent-line);
}

.label {
  display: flex;
  align-items: center;
  gap: var(--space-2xs);
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--color-fg-2);
}

.label-icon {
  flex: none;
}

.value {
  margin: 0;
  font-size: var(--font-size-title-2);
  line-height: var(--line-height-title-2);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.metric-sources {
  border-color: var(--color-accent-line);
  background-color: var(--color-accent-soft);
}

.metric-sources .label {
  color: var(--color-on-accent-soft);
}

.metric-sources .value {
  color: var(--color-accent-fill);
}

.of {
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-regular);
  color: var(--color-fg-2);
}

.sub {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--color-fg-2);
}

.meter {
  block-size: 4px;
  border-radius: var(--radius-pill);
  background-color: var(--color-line);
  overflow: hidden;
}

.fill {
  display: block;
  block-size: 100%;
  border-radius: var(--radius-pill);
  background-color: var(--color-accent);
  transition: width var(--duration-fast) var(--ease-out);
}

.hunt-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  inline-size: 2.25rem;
  block-size: 2.25rem;
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-pill);
  background-color: var(--color-panel-2);
}

.metric-hunt {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-xs);
  cursor: pointer;
  text-align: center;
}

.metric-hunt:disabled {
  opacity: var(--opacity-dimmed);
  cursor: wait;
}

.metric-hunt:hover:not(:disabled) {
  background-color: var(--color-panel-2);
}

.metric-hunt.is-hunting .hunt-icon {
  color: var(--color-accent-fill);
  border-color: var(--color-accent-line);
}

.metric-hunt .value {
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
}

/* The release page's side rail: one grouped surface, each metric a row, not five small cards. */
.metrics[data-layout="column"] {
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
  overflow: hidden;
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.metrics[data-layout="column"] .metric {
  padding: var(--space-md) var(--space-lg);
  border: 0;
  border-radius: 0;
  background-color: transparent;
}

.metrics[data-layout="column"] .metric + .metric {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.metrics[data-layout="column"] .metric-sources {
  background-color: var(--color-accent-soft);
}

.metrics[data-layout="column"] .metric-hunt {
  flex-direction: row;
  justify-content: flex-start;
  gap: var(--space-sm);
  text-align: start;
}

.metrics[data-layout="column"] .metric-hunt .value {
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
}

@media (width <= 900px) {
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .metrics[data-layout="column"] {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
