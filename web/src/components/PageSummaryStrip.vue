<script setup lang="ts">
import type { IconName } from "../icons.ts";
import type { StatusTone } from "../status-labels.ts";
import AppIcon from "./AppIcon.vue";

export type PageSummaryItem = {
  label: string;
  value: number;
  icon: IconName;
  tone: StatusTone;
};

defineProps<{
  items: readonly PageSummaryItem[];
}>();
</script>

<template>
  <div class="summary-strip" role="group" :aria-label="items.map((item) => item.label).join(', ')">
    <div v-for="(item, index) in items" :key="`${item.label}-${index}`" class="summary-cell">
      <span class="summary-icon" :class="`tone-${item.tone}`" aria-hidden="true">
        <AppIcon :name="item.icon" />
      </span>
      <span class="summary-text">
        <span class="summary-value">{{ item.value.toLocaleString() }}</span>
        <span class="summary-label">{{ item.label }}</span>
      </span>
    </div>
  </div>
</template>

<style scoped>
.summary-strip {
  display: inline-flex;
  align-items: stretch;
  max-width: 100%;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--panel-2) 88%, var(--bg));
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}
.summary-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-right: 0.5px solid var(--hairline);
}
.summary-cell:last-child {
  border-right: 0;
}
.summary-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  flex-shrink: 0;
}
.summary-icon :deep(svg) {
  width: 15px;
  height: 15px;
}
.summary-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.summary-value {
  font-size: 15px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.summary-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--fg-3);
  line-height: 1.2;
}

@media (max-width: 720px) {
  .summary-strip {
    display: flex;
    flex-direction: column;
    width: 100%;
  }
  .summary-cell {
    border-right: 0;
    border-bottom: 0.5px solid var(--hairline);
  }
  .summary-cell:last-child {
    border-bottom: 0;
  }
}
</style>
