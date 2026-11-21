<script setup lang="ts">
/**
 * The one release row, shared by every list page: art, the record on two lines, and one action. The collection, the
 * wantlist, Other, the lanes of Needs you and Handling all say "this release, here is why, do this" — so they say it
 * with one component, which is what stops two of them showing the same release in two different shapes.
 *
 * The library's row is this plus a checkbox and a state cell; it is the exception because bulk hunting needs the
 * boxes, and the state is a status, not a why.
 */
import { RouterLink, type RouteLocationRaw } from "vue-router";

import UiButton from "./UiButton.vue";
import UiCover from "./UiCover.vue";

defineProps<{
  to: RouteLocationRaw;
  thumbUrl: string | null | undefined;
  artist: string;
  title: string;
  /** The why: the state, the tracks that need a hand, the catalog line. Empty when the title says enough. */
  meta?: string;
  /** The row's one action, as a label and its handler; none for a row that is only a link. */
  action?: string;
  actionPlain?: boolean;
}>();

const emit = defineEmits<{ action: [] }>();

defineSlots<{ trailing?: () => unknown }>();
</script>

<template>
  <RouterLink class="release-row" :to="to">
    <UiCover :url="thumbUrl" />
    <span class="rec">
      <span class="rec-title"
        ><strong>{{ artist }}</strong> — {{ title }}</span
      >
      <span v-if="meta" class="rec-meta">{{ meta }}</span>
    </span>
    <span class="act">
      <slot name="trailing">
        <UiButton
          v-if="action"
          size="sm"
          :variant="actionPlain ? 'plain' : 'default'"
          @click.prevent.stop="emit('action')"
          >{{ action }}</UiButton
        >
      </slot>
    </span>
  </RouterLink>
</template>

<style scoped>
.release-row {
  display: grid;
  grid-template-columns: var(--size-row) minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-md);
  min-height: var(--size-row);
  padding-block: var(--space-xs);
  color: inherit;
  text-decoration: none;
}

.release-row:hover {
  background: var(--color-hover);
}

.rec {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.rec-title,
.rec-meta {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rec-meta {
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

/* An empty action cell still holds its column: rows without a verb must not shift the ones with one. */
.act {
  display: flex;
  justify-content: flex-end;
  min-width: 5rem;
}
</style>
