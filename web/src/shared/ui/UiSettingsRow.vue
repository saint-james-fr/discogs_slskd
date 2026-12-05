<script setup lang="ts">
/**
 * One option inside a UiSettingsGroup: label, plain-English description of what changing it does,
 * an optional secondary hint (defaults or side effects), and a control slot.
 */
const { layout = "inline" } = defineProps<{
  label?: string | undefined;
  description?: string | undefined;
  hint?: string | undefined;
  /** "inline" places the control on the trailing side; "stacked" places wide controls below the copy. */
  layout?: "inline" | "stacked";
}>();
</script>

<template>
  <div class="row" :data-layout="layout">
    <div v-if="label || description || hint || $slots.meta" class="copy">
      <div v-if="label || $slots.meta" class="label-line">
        <span v-if="label" class="label">{{ label }}</span>
        <slot name="meta" />
      </div>
      <p v-if="description" class="description">{{ description }}</p>
      <p v-if="hint" class="hint">{{ hint }}</p>
    </div>
    <div v-if="$slots.default" class="control">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-md) var(--space-xl);
  padding: var(--space-lg) var(--space-xl);
}

.row[data-layout="stacked"] {
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: var(--space-md);
}

.copy {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.label-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}

.label {
  color: var(--color-fg);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-body);
}

.description {
  max-width: 58ch;
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

/* Narrow: the control moves under its label instead of being squeezed beside it. */
@media (width < 56.25rem) {
  .row {
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
    gap: var(--space-md);
    padding: var(--space-lg) var(--space-xl);
  }

  .control {
    justify-content: flex-start;
    min-width: 0;
  }
}

.hint {
  max-width: 58ch;
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
}

.control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-sm);
}

.row[data-layout="stacked"] .control {
  display: grid;
  justify-content: stretch;
  gap: var(--space-sm);
}
</style>
