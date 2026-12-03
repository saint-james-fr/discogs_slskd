<script setup lang="ts">
/**
 * A search field with the A–Z jump in front of it, as one control: "B — Search" reads the same way every time, and
 * the jump stops taking a slot of its own on the filter line. The pair is two fields for a screen reader because they
 * are two things to set, but they sit in one box, so the line stays one row.
 */
import { useId } from "vue";

import UiIcon from "@/shared/ui/UiIcon.vue";

const { letterOptions } = defineProps<{
  letterOptions: readonly { value: string; label: string }[];
  /** Names the jump box for the accessible name of the pair: "First letter". */
  letterLabel: string;
}>();

const letter = defineModel<string>("letter", { required: true });
const text = defineModel<string>("text", { required: true });

const letterId = useId();
const textId = useId();
</script>

<template>
  <div class="search-split" role="group" :aria-label="letterLabel">
    <span class="letter-wrap">
      <select
        :id="letterId"
        v-model="letter"
        class="letter"
        :data-active="letter !== '' ? 'true' : undefined"
        :aria-label="letterLabel"
        :title="letterLabel"
      >
        <option v-for="option in letterOptions" :key="option.value" :value="option.value">
          {{ option.value === "" ? "All" : option.label }}
        </option>
      </select>
      <UiIcon class="letter-chevron" name="chevron-down" size="sm" aria-hidden="true" />
    </span>
    <input
      :id="textId"
      v-model="text"
      class="text"
      type="search"
      placeholder="Search"
      aria-label="Search artists and titles"
      autocorrect="off"
      autocapitalize="off"
      spellcheck="false"
    />
  </div>
</template>

<style scoped>
.search-split {
  display: inline-flex;
  align-items: stretch;
  flex: 1 1 240px;
  min-width: 200px;
  min-height: var(--size-control-sm);
  overflow: hidden;
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-inset);
}

.search-split:focus-within {
  border-color: var(--color-focus);
  box-shadow: var(--shadow-focus);
}

/* A divider, not a border: the box is one control and the seam between its halves should read as one. */
.letter-wrap {
  position: relative;
  display: flex;
  flex: 0 0 auto;
}

.letter {
  width: 3.75rem;
  min-height: 0;
  padding-inline: var(--space-sm) calc(var(--space-sm) + var(--size-icon-sm) + var(--space-2xs));

  /* No native arrow: it is the part that overflows a fixed-width segment. */
  appearance: none;
  border: 0;
  border-inline-end: var(--border-hairline) solid var(--color-hairline);
  border-radius: 0;
  background-color: var(--color-panel-2);
  color: var(--color-fg-2);
  font: inherit;
  font-size: var(--font-size-callout);
  outline: none;
}

.letter-chevron {
  position: absolute;
  inset-inline-end: var(--space-xs);
  top: 50%;
  translate: 0 -50%;
  color: var(--color-fg-3);
  pointer-events: none;
}

.letter[data-active] {
  background-color: var(--color-accent-soft);
  color: var(--color-on-accent-soft);
}

.text {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  padding-inline: var(--space-sm);
  border: 0;
  background: transparent;
  color: var(--color-fg);
  font: inherit;
  font-size: var(--font-size-callout);
  outline: none;
}

.text::placeholder {
  color: var(--color-placeholder);
}
</style>
