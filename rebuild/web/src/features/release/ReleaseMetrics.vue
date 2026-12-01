<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{
  covered: number;
  total: number;
  sources: number;
  bestQuality: string;
  lastWhen: string | undefined;
  lastWhat: string | undefined;
}>();

const percent = computed(() => (props.total === 0 ? 0 : Math.round((props.covered / props.total) * 100)));
</script>

<template>
  <div class="metrics" aria-label="Where this release stands">
    <article class="metric">
      <p class="label">Coverage</p>
      <p class="value">
        <template v-if="total > 0">
          {{ covered }}
          <span class="of">of {{ total }}</span>
        </template>
        <template v-else>—</template>
      </p>
      <div v-if="total > 0" class="meter" aria-hidden="true">
        <span class="fill" :style="{ width: `${percent}%` }" />
      </div>
    </article>
    <article class="metric">
      <p class="label">Sources found</p>
      <p class="value">{{ sources }}</p>
    </article>
    <article class="metric">
      <p class="label">Best quality</p>
      <p class="value">{{ bestQuality }}</p>
    </article>
    <article class="metric">
      <p class="label">Last search</p>
      <p class="value">{{ lastWhen ?? "Never" }}</p>
      <p v-if="lastWhat" class="sub">{{ lastWhat }}</p>
    </article>
  </div>
</template>

<style scoped>
/* Four facts, one glance: how much the folders hold and what the last search left. */
.metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-md);
}

.metric {
  display: grid;
  align-content: start;
  gap: var(--space-xs);
  padding: var(--space-md) var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.label {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--color-fg-2);
}

.value {
  margin: 0;
  font-size: var(--font-size-title-2);
  line-height: var(--line-height-title-2);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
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

@media (width <= 900px) {
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
