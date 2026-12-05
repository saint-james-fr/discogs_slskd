<script setup lang="ts">
import { computed, useId, useSlots } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";

import UiButton from "./UiButton.vue";
import UiCover from "./UiCover.vue";

/**
 * The one release-shaped list row: optional selection, optional art, the record on two lines, the state when the list
 * shows one, and one action. Every list that says "this release, here is why, do this" uses it — Needs you, Handling,
 * Hunt, Transfers, the library's scopes and Maintenance — so the same release cannot wear two different shapes.
 *
 * The row owns structure, interaction and tokenized paint. It does **not** own column widths: a page sets its own
 * `grid-cols-[…]` on the row, because the library's state column and Maintenance's pick/cover lanes are page layout,
 * not part of the row's grammar. The row is always a grid, and every cell in the grammar is rendered or omitted by a
 * prop/slot:
 *
 *   pick · cover · record · state · act
 *
 * When `to` is set the record carries a stretched link, so the whole row opens the release without nesting the
 * checkbox or the action inside the anchor. `compact` is the Maintenance shape (no state cell, cover optional);
 * `density="compact"` is the library's Compact density (shorter row, smaller art, no meta line).
 */
const props = defineProps<{
  /** The release this row opens. Absent for a row that acts in place (Maintenance). */
  to?: RouteLocationRaw;
  /** `undefined` leaves the cover column out; `null` keeps the box with its disc placeholder. */
  thumbUrl?: string | null;
  artist?: string;
  title: string;
  /** The why: the state, the tracks that need a hand, the catalog line. */
  meta?: string;
  /** The row's one action, as a label and its handler; none for a row that is only a link. */
  action?: string | undefined;
  actionVariant?: "default" | "primary" | "plain";
  actionDisabled?: boolean;
  stateHeadline?: string;
  stateDetail?: string | undefined;
  stateTone?: "neutral" | "accent" | "ok" | "warn" | "bad" | "info";
  /** Maintenance rows: drop the state cell and let the cover be optional. */
  compact?: boolean;
  /** Keep the action out of the resting row; hover or keyboard focus reveals it. */
  revealAction?: boolean;
  /** Narrow rows: put the action under the record instead of beside it. For rows with more than one verb. */
  stackAction?: boolean;
  /** How tall the row reads. Compact hides the meta line and shrinks the art with the row. */
  density?: "comfortable" | "compact";
}>();

const emit = defineEmits<{ action: [] }>();

defineSlots<{
  pick?: () => unknown;
  cover?: () => unknown;
  /** The record's second line, when it is more than the `meta` string (a transfer's progress, for one). */
  meta?: () => unknown;
  /** What sits under the state headline: the track bar, when the page has one. Replaces `stateDetail`. */
  state?: () => unknown;
  trailing?: () => unknown;
}>();

/** The state is a sibling of the stretched link; describing the link with it keeps the status audible. */
const stateId = useId();
const slots = useSlots();

const classes = computed(() => [
  "group list-row relative isolate grid items-center text-body",
  props.density === "compact"
    ? "min-h-(--size-row-compact) gap-sm py-2xs"
    : "min-h-(--size-row) gap-md py-xs",
  // Only a row that goes somewhere washes under the pointer; Maintenance rows act in place.
  props.to === undefined ? "" : "hover:bg-hover",
]);

/** The action cell keeps its width when empty so rows with and without a verb do not shift. */
const actClass = computed(() => [
  props.compact
    ? "act relative z-10 flex items-center justify-end gap-xs pe-md"
    : "act relative z-10 flex min-w-[5rem] items-center justify-end gap-xs pe-md max-shell:min-w-0",
  props.revealAction
    ? "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 max-shell:opacity-100"
    : "",
  props.stackAction ? actStackClass.value : "",
]);

/**
 * Narrow rows keep the grammar (pick · cover · record · state · act) but stack the state under the record: at phone
 * widths a 12.5rem state column would leave the record a few characters wide. The page owns the narrow tracks; the
 * row only says which cell moves, so a list with a pick cell and one without both land under the record.
 */
const stateClass = computed(() => [
  "state grid min-w-0 justify-items-start gap-2xs",
  slots.pick === undefined
    ? "max-shell:col-start-2 max-shell:row-start-2"
    : "max-shell:col-start-3 max-shell:row-start-2",
]);

/** A row with several verbs stacks them under the record at phone widths: three buttons beside a title leave none. */
const actStackClass = computed(() =>
  slots.pick === undefined
    ? "max-shell:col-start-2 max-shell:row-start-2 max-shell:justify-start"
    : "max-shell:col-start-3 max-shell:row-start-3 max-shell:justify-start",
);

/** The dot in the state cell; the label beside it still says the state, so colour is never the only signal. */
const dotTone = computed(() => {
  const tone = props.stateTone ?? "neutral";
  switch (tone) {
    case "neutral":
      return "bg-fg-3";
    case "accent":
      return "bg-accent";
    case "ok":
      return "bg-ok";
    case "warn":
      return "bg-warn";
    case "bad":
      return "bg-bad";
    case "info":
      return "bg-info";
    default: {
      const unhandled: never = tone;
      return unhandled;
    }
  }
});
</script>

<template>
  <div :class="classes" :data-compact="compact ? '' : undefined" :data-density="density ?? 'comfortable'">
    <span v-if="$slots.pick" class="pick relative z-10 flex items-center justify-center">
      <slot name="pick" />
    </span>
    <span v-if="$slots.cover || thumbUrl !== undefined" class="cover-cell flex items-center justify-center">
      <slot name="cover">
        <UiCover :url="thumbUrl" :size="density === 'compact' ? 'sm' : 'md'" />
      </slot>
    </span>
    <span class="rec grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2xs">
      <RouterLink
        v-if="to"
        class="rec-link min-w-0 text-inherit no-underline after:absolute after:inset-0 after:content-['']"
        :to="to"
        :aria-describedby="!compact && stateHeadline !== undefined ? stateId : undefined"
      >
        <span class="rec-title block truncate">
          <strong v-if="artist">{{ artist }}</strong><template v-if="artist && title"> — </template
          >{{ title }}
        </span>
        <span
          v-if="(meta || $slots.meta) && density !== 'compact'"
          class="rec-meta block truncate text-callout text-fg-3"
        >
          <slot name="meta">{{ meta }}</slot>
        </span>
      </RouterLink>
      <template v-else>
        <span class="rec-title block truncate">
          <strong v-if="artist">{{ artist }}</strong><template v-if="artist && title"> — </template
          >{{ title }}
        </span>
        <span
          v-if="(meta || $slots.meta) && density !== 'compact'"
          class="rec-meta block truncate text-callout text-fg-3"
        >
          <slot name="meta">{{ meta }}</slot>
        </span>
      </template>
    </span>
    <span v-if="!compact && (stateHeadline !== undefined || $slots.state)" :id="stateId" :class="stateClass">
      <span
        v-if="stateHeadline !== undefined"
        class="state-line inline-flex items-center gap-sm font-medium"
        :data-tone="stateTone ?? 'neutral'"
      >
        <span class="dot size-(--size-icon-sm) shrink-0 rounded-pill" :class="dotTone" aria-hidden="true" />
        {{ stateHeadline }}
      </span>
      <slot name="state">
        <span v-if="stateDetail" class="state-detail block truncate text-callout text-fg-3">{{
          stateDetail
        }}</span>
      </slot>
    </span>
    <span :class="actClass">
      <slot name="trailing">
        <UiButton
          v-if="action"
          size="sm"
          :variant="actionVariant ?? 'default'"
          :disabled="actionDisabled"
          @click.prevent.stop="emit('action')"
          >{{ action }}</UiButton
        >
      </slot>
    </span>
  </div>
</template>

<style scoped>
/* The row is the hover target, not the 6px rail: hovering anywhere on a release reveals its track legend, so the
   status and the bar are one place to aim at. The short delay keeps a fast pass down the list quiet. The deeper
   selector outranks the bar primitive's own hover rule regardless of style injection order. */
.list-row:hover :deep(.track-bar-wrap > .legend) {
  opacity: 1;
  translate: 0 0;
  transition-delay: var(--duration-fast);
}

/* Narrow rows are two tight lines: a small cover spans record and state, and the legend is held, not always on
   screen. Pressing the row (a touch has no hover) reveals the same counts. */
@media (width < 56.25rem) {
  /* A two-line row: record on top, then one line holding the state and its slim rail. The row gap is the only air
     between them, so the row's height is the target height, not the artwork's. */
  .list-row {
    row-gap: var(--space-2xs);
  }

  .cover-cell :deep(.cover) {
    inline-size: var(--size-row-compact);
    block-size: var(--size-row-compact);
  }

  .state {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
  }

  /* The label keeps its one line; the rail takes what is left. */
  .state-line {
    flex: none;
    white-space: nowrap;
  }

  .state :deep(.track-bar-wrap) {
    flex: 1 1 auto;
    min-inline-size: 0;
  }

  .list-row:active :deep(.track-bar-wrap > .legend) {
    opacity: 1;
    translate: 0 0;
  }
}
</style>
