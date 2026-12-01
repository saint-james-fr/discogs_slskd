<script setup lang="ts">
/**
 * Accessible disclosure row for FAQ entries, built on native <details>/<summary>.
 */
import UiIcon from "./UiIcon.vue";

defineProps<{
  question: string;
  tag?: string | undefined;
  open?: boolean;
}>();
</script>

<template>
  <details class="faq-item" :open="open || undefined">
    <summary class="trigger">
      <span class="chevron" aria-hidden="true">
        <UiIcon name="chevron-right" size="sm" />
      </span>
      <span class="question">{{ question }}</span>
      <span v-if="tag" class="tag">{{ tag }}</span>
    </summary>
    <div class="answer">
      <slot />
    </div>
  </details>
</template>

<style scoped>
.faq-item {
  min-width: 0;
}

.trigger {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-md);
  padding: var(--space-lg) var(--space-xl);
  color: var(--color-fg);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-body);
  list-style: none;
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.trigger::-webkit-details-marker {
  display: none;
}

.trigger:hover {
  background-color: var(--color-hover);
}

.chevron {
  display: inline-flex;
  color: var(--color-fg-3);
  transition: transform var(--duration-fast) var(--ease-out);
}

.faq-item[open] .chevron {
  color: var(--color-accent);
  transform: rotate(90deg);
}

.question {
  min-width: 0;
}

.tag {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-caption);
  white-space: nowrap;
}

.answer {
  display: grid;
  gap: var(--space-sm);
  padding: 0 var(--space-xl) var(--space-lg) calc(var(--space-xl) + var(--size-icon-sm) + var(--space-md));
  color: var(--color-fg-2);
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
}

.answer :deep(p) {
  max-width: 62ch;
  margin: 0;
}

.answer :deep(ul) {
  display: grid;
  gap: var(--space-xs);
  max-width: 62ch;
  margin: 0;
  padding-inline-start: var(--space-xl);
}
</style>
