<script setup lang="ts">
import UiIcon from "./UiIcon.vue";

/**
 * A search is running and there is nothing to show yet. Not a measured progress bar — nobody knows how many peers
 * will answer — so it is the app saying "still looking", with the mark's flame rather than a spinner, and it
 * disappears the moment the first result lands.
 */
const { label = "Searching Soulseek", detail } = defineProps<{
  label?: string;
  /** What the network has said so far, when that is knowable before the answers are. */
  detail?: string | undefined;
}>();
</script>

<template>
  <div class="progress" role="progressbar" :aria-label="label" aria-valuetext="Searching">
    <span class="rail" aria-hidden="true"><span class="flame" /></span>
    <span class="label">
      <UiIcon name="flame" size="sm" />
      {{ label }}…
      <span v-if="detail" class="detail">· {{ detail }}</span>
    </span>
  </div>
</template>

<style scoped>
.progress {
  display: grid;
  gap: var(--space-xs);
}

.rail {
  position: relative;
  display: block;
  height: 3px;
  overflow: hidden;
  border-radius: var(--radius-pill);
  background-color: var(--color-panel-2);
}

.flame {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  width: 38%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--color-accent-soft), var(--color-accent), var(--color-accent-soft));
  animation: sweep var(--duration-pulse) var(--ease-out) infinite alternate;
}

.label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.detail {
  color: var(--color-fg-3);
}

@keyframes sweep {
  from {
    translate: -20% 0;
  }

  to {
    translate: 280% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .flame {
    width: 100%;
    animation: none;
    opacity: var(--opacity-dimmed);
  }
}
</style>
