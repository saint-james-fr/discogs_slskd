<script setup lang="ts">
import type { InboxLane } from "../../../src/releases/inbox-lanes.ts";
import type { IconName } from "../icons.ts";
import type { StatusTone } from "../status-labels.ts";
import AppIcon from "./AppIcon.vue";

export type PageSummaryTarget = { view: "needs-you"; lane: InboxLane };

export type PageSummaryItem = {
  label: string;
  value: number;
  icon: IconName;
  tone: StatusTone;
  target?: PageSummaryTarget;
};

defineProps<{
  items: readonly PageSummaryItem[];
}>();

const emit = defineEmits<{
  activate: [item: PageSummaryItem];
}>();
</script>

<template>
  <div class="summary-strip" role="group" :aria-label="items.map((item) => item.label).join(', ')">
    <component
      :is="item.target ? 'button' : 'div'"
      v-for="(item, index) in items"
      :key="`${item.label}-${index}`"
      :type="item.target ? 'button' : undefined"
      class="summary-cell"
      :class="{ 'is-action': item.target }"
      @click="item.target ? emit('activate', item) : undefined"
    >
      <span class="summary-icon" :class="`tone-${item.tone}`" aria-hidden="true">
        <AppIcon :name="item.icon" />
      </span>
      <span class="summary-text">
        <span class="summary-value">{{ item.value.toLocaleString() }}</span>
        <span class="summary-label">{{ item.label }}</span>
      </span>
    </component>
  </div>
</template>

<style scoped>
.summary-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(0, 1fr));
  align-items: stretch;
  width: 100%;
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
  justify-content: flex-start;
  gap: 10px;
  min-width: 0;
  margin: 0;
  padding: 10px 16px;
  border: 0;
  border-right: 0.5px solid var(--hairline);
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: left;
  box-sizing: border-box;
}
.summary-cell:last-child {
  border-right: 0;
}
.summary-cell.is-action {
  cursor: pointer;
  transition: background-color var(--duration-fast, 150ms) var(--ease-out, ease);
}
@media (hover: hover) and (pointer: fine) {
  .summary-cell.is-action:hover {
    background: var(--surface-hover);
  }
}
.summary-cell.is-action:focus-visible {
  outline-offset: -2px;
  z-index: 1;
}
.summary-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--control-h);
  height: var(--control-h);
  border-radius: 6px;
  flex-shrink: 0;
}
.summary-icon :deep(svg) {
  width: 14px;
  height: 14px;
}
.summary-icon.tone-neutral {
  background: var(--panel-3);
  color: var(--fg);
}
.summary-icon.tone-waiting {
  background: var(--pill-waiting-soft);
  color: var(--pill-waiting);
}
.summary-icon.tone-active {
  background: var(--accent-bg);
  color: var(--accent-on-soft);
}
.summary-icon.tone-candidates {
  background: var(--pill-candidates-soft);
  color: var(--pill-candidates);
}
.summary-icon.tone-done {
  background: var(--success-bg);
  color: var(--success);
}
.summary-icon.tone-attention {
  background: var(--warning-bg);
  color: var(--warning);
}
.summary-icon.tone-failed {
  background: var(--danger-bg);
  color: var(--danger);
}
.summary-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.summary-value {
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  line-height: 1.15;
}
.summary-label {
  font-size: var(--control-font);
  font-weight: 500;
  color: var(--fg-2);
  line-height: 1.15;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 720px) {
  .summary-strip {
    display: flex;
    flex-direction: column;
    width: 100%;
  }
  .summary-cell {
    width: 100%;
    border-right: 0;
    border-bottom: 0.5px solid var(--hairline);
  }
  .summary-cell:last-child {
    border-bottom: 0;
  }
}
</style>
