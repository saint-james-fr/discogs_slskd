<script setup lang="ts">
defineProps<{
  title: string;
  /** Lets the page name its region after the title (`aria-labelledby`). The title takes focus (not Tab) when a
   * route opens the page, so screen readers announce where they are. */
  titleId?: string;
  /** The small section label above the title: Library, Hunt, Settings, Insights. */
  eyebrow?: string;
  /** One line under the title: the live count or the sentence that explains this page. */
  description?: string | undefined;
}>();

defineSlots<{
  /** Leading art or glyph, before the title: the release page's cover. */
  leading?: () => unknown;
  /** Next to the title: what the page is doing right now. */
  status?: () => unknown;
  actions?: () => unknown;
}>();
</script>

<template>
  <header class="page-header" data-tauri-drag-region>
    <div v-if="$slots.leading" class="leading" data-tauri-drag-region><slot name="leading" /></div>
    <div class="titles" data-tauri-drag-region>
      <div v-if="eyebrow" class="eyebrow" data-tauri-drag-region>{{ eyebrow }}</div>
      <div class="title-row">
        <h1 :id="titleId" tabindex="-1" data-tauri-drag-region>{{ title }}</h1>
        <div v-if="$slots.status" class="status" data-tauri-drag-region><slot name="status" /></div>
      </div>
      <p v-if="description" class="description" data-tauri-drag-region>{{ description }}</p>
    </div>
    <div v-if="$slots.actions" class="actions"><slot name="actions" /></div>
  </header>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: flex-start;
  gap: var(--space-lg);
  min-height: var(--size-drag-zone);
}

.leading {
  display: flex;
  flex: none;
  align-items: center;
}

.titles {
  display: grid;
  min-width: 0;
  gap: var(--space-2xs);
  padding-block-start: var(--space-sm);
}

.eyebrow {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  letter-spacing: var(--tracking-caps);
  line-height: var(--line-height-caption);
  text-transform: uppercase;
}

.title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-md);
  min-width: 0;
}

h1 {
  margin: 0;
}

.status {
  color: var(--color-fg-2);
}

.description {
  max-width: 80ch;
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.actions {
  display: flex;
  flex: none;
  gap: var(--space-md);
  margin-inline-start: auto;
  align-self: center;
}

/* Narrow: the actions drop to their own line and wrap, instead of squeezing the title or clipping off-screen. */
@media (width < 56.25rem) {
  .page-header {
    flex-wrap: wrap;
    gap: var(--space-sm) var(--space-md);
    padding-block-start: var(--space-xs);
  }

  .titles {
    flex: 1 1 12rem;
  }

  .actions {
    flex: 1 1 100%;
    flex-wrap: wrap;
    align-self: auto;
    margin-inline-start: 0;
  }
}
</style>
