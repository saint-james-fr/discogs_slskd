<script setup lang="ts">
import { useId } from "vue";

import UiIconButton from "./UiIconButton.vue";

const { compact, expandable, expanded } = defineProps<{
  title: string;
  subtitle?: string;
  /** The row whose detail is open next to the list. */
  selected?: boolean;
  /** Shows a disclosure button; the caller owns `expanded` and flips it on `toggle`. */
  expandable?: boolean;
  expanded?: boolean;
  compact?: boolean;
}>();

const emit = defineEmits<{ select: []; toggle: [] }>();

defineSlots<{
  leading?: () => unknown;
  trailing?: () => unknown;
  details?: () => unknown;
}>();

const detailsId = useId();
</script>

<template>
  <div
    class="row"
    :data-selected="selected ? 'true' : undefined"
    :data-compact="compact ? 'true' : undefined"
  >
    <div class="line">
      <div v-if="$slots.leading" class="leading"><slot name="leading" /></div>
      <button
        type="button"
        class="main"
        :aria-current="selected ? 'true' : undefined"
        @click="emit('select')"
      >
        <span class="title">{{ title }}</span>
        <span v-if="subtitle" class="subtitle">{{ subtitle }}</span>
      </button>
      <div v-if="$slots.trailing" class="trailing"><slot name="trailing" /></div>
      <UiIconButton
        v-if="expandable"
        class="disclosure"
        :data-expanded="expanded ? 'true' : undefined"
        icon="chevron-right"
        :label="expanded ? 'Hide details' : 'Show details'"
        size="sm"
        :aria-expanded="expanded ? 'true' : 'false'"
        :aria-controls="detailsId"
        @click="emit('toggle')"
      />
    </div>
    <div v-if="expandable && expanded" :id="detailsId" class="details"><slot name="details" /></div>
  </div>
</template>

<style scoped>
.row {
  border-bottom: 0.5px solid var(--color-hairline);
}

.line {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  min-height: var(--size-row);
  padding-inline: var(--space-md);
  transition: background-color var(--duration-fast) var(--ease-out);
}

.line:hover {
  background-color: var(--color-hover);
}

.row[data-compact] .line {
  min-height: var(--size-row-compact);
}

.row[data-selected] .line {
  background-color: var(--color-selected);
}

.leading,
.trailing {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--space-sm);
}

.main {
  display: grid;
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background-color: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: default;
}

.title,
.subtitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.title {
  font-weight: var(--font-weight-medium);
}

.subtitle {
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
}

.disclosure {
  transition: transform var(--duration-fast) var(--ease-out);
}

.disclosure[data-expanded] {
  transform: rotate(90deg);
}

.details {
  padding-block: 0 var(--space-lg);
  padding-inline: var(--space-md);
}
</style>
