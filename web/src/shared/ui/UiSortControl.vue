<script setup lang="ts" generic="T extends string">
/**
 * The list pages' second line: "Sort by" with its glyph, the order, then how rows are drawn. A reader should never
 * have to wonder whether a dropdown narrows the list or reorders it, so order lives on its own line, marked `sort`.
 */
import UiCount from "./UiCount.vue";
import UiIcon from "./UiIcon.vue";
import type { SelectOption } from "./UiSelect.vue";
import UiSelect from "./UiSelect.vue";

defineProps<{
  options: readonly SelectOption<T>[];
  /** Names the order, e.g. "Sort by". */
  label: string;
  /** How many rows the list is showing, said once at the end of the order line. */
  count?: number;
  countWord?: string;
}>();

const model = defineModel<T>({ required: true });
</script>

<template>
  <div class="order" role="group" :aria-label="`${label} and density`">
    <span class="label">
      <UiIcon class="glyph" name="sort" size="sm" />
      {{ label }}
    </span>
    <UiSelect v-model="model" :label="label" hide-label size="sm" :options="options" />
    <span class="spacer" />
    <UiCount v-if="count !== undefined" :value="count" />
    <span v-if="count !== undefined" class="count-word">{{ countWord ?? "releases" }}</span>
    <slot />
  </div>
</template>

<style scoped>
.order {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--space-sm);
}

.label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.glyph {
  color: var(--color-fg-3);
}

.spacer {
  flex: 1;
}

.count-word {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

/* Narrow: the order control wraps; the density segments drop under it instead of pushing the page sideways. */
@media (width < 56.25rem) {
  .order {
    flex-wrap: wrap;
    row-gap: var(--space-sm);
  }

  .order :deep(.field) {
    flex: 1 1 9rem;
    min-width: 0;
  }

  /* The select carries the accessible label; the visible "Sort by" line only costs a row at this width. */
  .label {
    display: none;
  }
}
</style>
