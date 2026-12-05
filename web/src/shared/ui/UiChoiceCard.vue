<script setup lang="ts">
/**
 * A compact selectable surface: cover + title + meta (Discogs hits, landing choices).
 * Use inside a radiogroup or listbox; the parent owns arrows / roles when needed.
 */
defineProps<{
  title: string;
  meta?: string | undefined;
  selected?: boolean | undefined;
  disabled?: boolean | undefined;
}>();

const emit = defineEmits<{
  select: [];
}>();
</script>

<template>
  <button
    type="button"
    class="card"
    :data-selected="selected ? 'true' : undefined"
    :disabled="disabled"
    :aria-pressed="selected ? 'true' : 'false'"
    @click="emit('select')"
  >
    <span v-if="$slots.leading" class="leading">
      <slot name="leading" />
    </span>
    <span class="body">
      <span class="title">{{ title }}</span>
      <span v-if="meta" class="meta">{{ meta }}</span>
    </span>
  </button>
</template>

<style scoped>
.card {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: var(--space-sm);
  width: 100%;
  margin: 0;
  padding: var(--space-sm);
  border: var(--border-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out);
}

.card:disabled {
  opacity: var(--opacity-dimmed);
  cursor: default;
}

.card:hover:enabled:not([data-selected]) {
  background-color: var(--color-panel-2);
}

.card[data-selected] {
  border-color: var(--color-accent);
  background-color: var(--color-accent-soft);
  box-shadow: var(--shadow-sm);
}

.leading {
  display: flex;
  flex-shrink: 0;
}

.body {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.title,
.meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.title {
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-body);
}

.meta {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-body);
}
</style>
