<script setup lang="ts">
/**
 * A macOS System Settings-style grouped surface: a quiet panel holding hairline-separated setting rows,
 * with an optional heading and description above and an optional footer below.
 */
defineProps<{
  title?: string | undefined;
  titleId?: string | undefined;
  description?: string | undefined;
}>();
</script>

<template>
  <div class="group" :aria-labelledby="title && titleId ? titleId : undefined">
    <header v-if="title || description || $slots.header" class="head">
      <div class="head-copy">
        <h3 v-if="title" :id="titleId" class="title">{{ title }}</h3>
        <p v-if="description" class="description">{{ description }}</p>
      </div>
      <div v-if="$slots.header" class="head-end">
        <slot name="header" />
      </div>
    </header>
    <div class="surface">
      <slot />
    </div>
    <footer v-if="$slots.footer" class="foot">
      <slot name="footer" />
    </footer>
  </div>
</template>

<style scoped>
.group {
  display: grid;
  gap: var(--space-sm);
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-xs) var(--space-md);
}

.head-copy {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.head-end {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}

.title {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-title-3);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-title-3);
}

.description {
  max-width: 64ch;
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.surface {
  display: grid;
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
}

.surface > :deep(* + *) {
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.foot {
  display: grid;
  gap: var(--space-xs);
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}
</style>
