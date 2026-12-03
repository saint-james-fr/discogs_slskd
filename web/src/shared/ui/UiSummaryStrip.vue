<script setup lang="ts">
import { RouterLink } from "vue-router";

import UiIcon from "./UiIcon.vue";
import type { SummaryCell } from "./summary-cell";

defineProps<{ cells: readonly SummaryCell[] }>();
</script>

<template>
  <div
    v-if="cells.length > 0"
    class="strip"
    role="group"
    :aria-label="cells.map((cell) => cell.label).join(', ')"
  >
    <component
      :is="cell.to ? RouterLink : 'div'"
      v-for="cell in cells"
      :key="cell.label"
      class="cell"
      :to="cell.to"
      :data-action="cell.to || (cell.links && cell.links.length > 0) ? 'true' : undefined"
    >
      <span class="glyph" :data-tone="cell.tone ?? 'neutral'" aria-hidden="true">
        <UiIcon :name="cell.icon" />
      </span>
      <span class="text">
        <span class="value">{{ cell.value.toLocaleString() }}</span>
        <span class="label-row">
          <span class="label">{{ cell.label }}</span>
          <span v-if="cell.links && cell.links.length > 0" class="cell-links">
            <button
              v-for="link in cell.links"
              :key="link.label"
              type="button"
              class="cell-link"
              @click.stop.prevent="link.onClick()"
            >
              {{ link.label }}
            </button>
          </span>
        </span>
      </span>
    </component>
  </div>
</template>

<style scoped>
/* One row of answers to "where am I": the reference app's `PageSummaryStrip`, in this app's tokens. The cells are
   separated by drawn lines rather than borders, so the strip reads as one object and not four cards. */
.strip {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-2);
  overflow: hidden;
}

.cell {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-md);
  min-width: 0;
  padding: var(--space-md) var(--space-lg);
  color: inherit;
  text-decoration: none;
}

.cell + .cell::before {
  content: "";
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  width: var(--border-hairline);
  background-color: var(--color-hairline);
}

.cell[data-action]:hover {
  background-color: var(--color-hover);
}

.glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--size-control-md);
  height: var(--size-control-md);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-3);
  color: var(--color-fg-2);
}

.glyph[data-tone="accent"] {
  background-color: var(--color-accent-soft);
  color: var(--color-on-accent-soft);
}

.glyph[data-tone="ok"] {
  background-color: var(--color-ok-soft);
  color: var(--color-ok);
}

.glyph[data-tone="warn"] {
  background-color: var(--color-warn-soft);
  color: var(--color-warn);
}

.glyph[data-tone="bad"] {
  background-color: var(--color-bad-soft);
  color: var(--color-bad);
}

.glyph[data-tone="info"] {
  background-color: var(--color-info-soft);
  color: var(--color-info);
}

.text {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.value {
  font-size: var(--font-size-title-3);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
  line-height: var(--line-height-title-3);
}

.label-row {
  display: flex;
  align-items: baseline;
  gap: var(--space-xs);
  min-width: 0;
}

.label {
  overflow: hidden;
  color: var(--color-fg-2);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell-links {
  display: inline-flex;
  flex: none;
  gap: var(--space-2xs);
}

.cell-link {
  padding: 0;
  border: none;
  background: none;
  color: var(--color-accent);
  font: inherit;
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
  text-decoration: underline;
  cursor: pointer;
}

.cell-link:hover {
  color: var(--color-fg);
}
</style>
