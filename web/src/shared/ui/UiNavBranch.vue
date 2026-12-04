<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";

import type { IconName } from "./icons";
import UiCount from "./UiCount.vue";
import UiIcon from "./UiIcon.vue";
import UiVisuallyHidden from "./UiVisuallyHidden.vue";

/** One destination inside a branch: its own count, because "Collection 170" and "Wantlist 4" are two lists. */
export type NavLeaf = {
  label: string;
  to: RouteLocationRaw;
  count?: number;
  /** Right-hand text instead of a count, for a stage that is a state rather than a number ("Paused"). */
  note?: string;
  /** Work is running for this destination now: a moving mark at the end of the row. */
  live?: boolean;
};

const props = withDefaults(
  defineProps<{
    label: string;
    icon: IconName;
    /** Every branch is open on first render unless the shell asks otherwise; collapsing is a choice. */
    leaves: readonly NavLeaf[];
    /** A page inside this branch is open, including one that is not a leaf of it (a release is in the Library). */
    current?: boolean;
    /** Start closed when the branch is not the page's own (the shell asks this for the long Needs you lane list). */
    defaultOpen?: boolean;
    /** Close when the page leaves the branch, so a lane list does not keep the rail tall on every other page. */
    autoCollapse?: boolean;
  }>(),
  { defaultOpen: true, autoCollapse: false },
);

/** The page's own branch opens; a branch the user opens itself stays open until they close it or leave it. */
const open = ref(props.defaultOpen);
watch(
  () => props.current,
  (current) => {
    if (current) {
      open.value = true;
    } else if (props.autoCollapse) {
      open.value = false;
    }
  },
);

/** A closed branch still says how much work is inside it. */
const totalCount = computed(() => props.leaves.reduce((sum, leaf) => sum + (leaf.count ?? 0), 0));
</script>

<template>
  <section class="branch">
    <button
      type="button"
      class="head"
      :aria-expanded="open"
      :data-current="current ? 'true' : undefined"
      @click="open = !open"
    >
      <span class="glyph"><UiIcon :name="icon" /></span>
      <span class="label">{{ label }}</span>
      <UiCount v-if="!open && totalCount > 0" :value="totalCount" />
      <UiIcon class="chevron" :name="open ? 'chevron-down' : 'chevron-right'" size="sm" />
    </button>
    <!-- Links, not a list: a nav's destinations are links, and list semantics here would put a second "list" on every
         page for no reader's benefit. -->
    <div v-show="open" class="leaves">
      <RouterLink v-for="leaf in leaves" :key="leaf.label" class="leaf" :to="leaf.to">
        <span class="leaf-label">{{ leaf.label }}</span>
        <span v-if="leaf.note" class="leaf-note">{{ leaf.note }}</span>
        <UiCount v-else-if="leaf.count !== undefined && leaf.count > 0" :value="leaf.count" />
        <span v-if="leaf.live" class="live" aria-hidden="true">
          <UiIcon name="activity" size="sm" />
        </span>
        <UiVisuallyHidden v-if="leaf.live">Active now</UiVisuallyHidden>
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.branch {
  display: grid;
  gap: var(--space-2xs);
}

.head {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  width: 100%;
  min-height: var(--size-control-md);
  padding: var(--space-2xs) var(--space-md);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-fg-2);
  font: inherit;
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  cursor: pointer;
}

.head:hover {
  background-color: var(--color-hover);
}

.glyph {
  display: inline-flex;
  color: var(--color-accent);
}

.label {
  flex: 1;
  text-align: start;
  letter-spacing: var(--tracking-caps);
  text-transform: uppercase;
}

/* A page inside the branch is open (a release belongs to the Library): the head says so, since no leaf is the page. */
.head[data-current] {
  color: var(--color-fg);
}

.head[data-current] .label {
  color: var(--color-fg);
}

.chevron {
  color: var(--color-fg-3);
}

.leaves {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;

  /* The branch label starts after its glyph; children line up with that text, not the glyph. */
  padding: 0 0 0 calc(var(--space-md) + var(--space-lg));
  list-style: none;
}

.leaf {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-height: var(--size-control-sm);
  padding-inline: var(--space-md);
  border-radius: var(--radius-sm);
  color: var(--color-fg);
  font-size: var(--font-size-body);
  text-decoration: none;
}

.leaf:hover {
  background-color: var(--color-hover);
}

.leaf[aria-current="page"] {
  background-color: var(--color-selected);
  font-weight: var(--font-weight-medium);
}

.leaf-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.leaf-note {
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
}

/* A search or a hunt is running for this destination: a small accent mark that breathes, quiet enough to sit beside a
   count. Reduced motion keeps the mark and drops the pulse. */
.live {
  display: inline-flex;
  flex: none;
  color: var(--color-accent);
  animation: live-pulse var(--duration-pulse) var(--ease-out) infinite;
}

@keyframes live-pulse {
  0%,
  100% {
    opacity: 1;
  }

  50% {
    opacity: var(--opacity-dimmed);
  }
}

@media (prefers-reduced-motion: reduce) {
  .live {
    animation: none;
  }
}

/* Touch: the branch head and every leaf are full row targets in the drawer. */
@media (width < 56.25rem) {
  .head,
  .leaf {
    min-height: var(--size-tap);
  }
}
</style>
