<script setup lang="ts">
import { ref } from "vue";

import type { ReleaseView } from "@/shared/ipc";
import type { IconName } from "@/shared/ui/icons";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";

import type { PrimaryAction } from "./release-action";

type HeroAction = {
  key: string;
  label: string;
  icon: IconName;
  danger?: boolean;
  run: () => void;
};

defineProps<{
  view: ReleaseView;
  state: { label: string; tone: PillTone };
  /** Year, label · catalog number, format, genres · styles: one badge each, as the record describes itself. */
  meta: readonly string[];
  primary: PrimaryAction;
  primaryIcon: IconName;
  primaryBusy: boolean;
  /** The one secondary verb beside the primary: a hunt that is waiting on tracks. */
  quick: HeroAction | undefined;
  /** Everything else, one menu: the safe actions first, the destructive one in the footer. */
  menu: readonly HeroAction[];
}>();

const emit = defineEmits<{ primary: []; close: [] }>();

const open = ref(false);
</script>

<template>
  <article class="hero" aria-labelledby="release-title">
    <UiCover
      :url="view.coverUrl ?? view.release.thumbUrl"
      size="xl"
      :alt="`Cover of ${view.release.title}`"
    />

    <div class="body">
      <p class="artist">
        {{ view.release.artist }}
        <UiPill :tone="state.tone">{{ state.label }}</UiPill>
      </p>
      <h1 id="release-title" class="title">{{ view.release.title }}</h1>

      <ul v-if="meta.length > 0" class="meta" aria-label="Release details">
        <li v-for="line in meta" :key="line">{{ line }}</li>
      </ul>

      <div class="actions" @keydown.esc="open = false">
        <UiButton
          v-if="primary.kind !== 'none'"
          variant="primary"
          size="md"
          :icon="primaryIcon"
          :busy="primaryBusy"
          @click="emit('primary')"
        >
          {{ primary.label }}
        </UiButton>
        <UiButton
          v-if="quick"
          :icon="quick.icon"
          @click="
            quick.run();
            emit('close');
          "
        >
          {{ quick.label }}
        </UiButton>
        <div class="more">
          <UiButton
            :aria-expanded="open"
            aria-haspopup="menu"
            :aria-label="open ? 'Close actions' : 'More actions'"
            @click="open = !open"
          >
            …
          </UiButton>
          <div v-if="open" class="scrim" @click="open = false" />
          <menu v-if="open" class="menu">
            <UiButton
              v-for="action in menu"
              :key="action.key"
              :variant="action.danger ? 'danger' : 'plain'"
              size="sm"
              :icon="action.icon"
              @click="
                action.run();
                open = false;
                emit('close');
              "
            >
              {{ action.label }}
            </UiButton>
          </menu>
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
/* The release's identity: one big cover, then who it is, then the one verb that moves it. */
.hero {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: var(--space-xl);
  padding: var(--space-lg) var(--space-xl);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.body {
  display: grid;
  gap: var(--space-sm);
  min-width: 0;
}

.artist {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin: 0;
  font-size: var(--font-size-body);
  color: var(--color-fg-2);
}

.title {
  margin: 0;
  font-size: var(--font-size-title-1);
  line-height: var(--line-height-title-1);
  font-weight: var(--font-weight-semibold);
  overflow-wrap: anywhere;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.meta li {
  padding: var(--space-2xs) var(--space-sm);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-caption);
  color: var(--color-fg-2);
  white-space: nowrap;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
  margin-block-start: var(--space-xs);
}

.more {
  position: relative;
}

.scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
}

.menu {
  position: absolute;
  z-index: calc(var(--z-overlay) + 1);
  inset-block-start: calc(100% + var(--space-xs));
  inset-inline-start: 0;
  display: grid;
  min-width: 15rem;
  margin: 0;
  padding: var(--space-2xs);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
}

.menu :deep(button) {
  justify-content: flex-start;
  width: 100%;
}

@media (width <= 700px) {
  .hero {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
