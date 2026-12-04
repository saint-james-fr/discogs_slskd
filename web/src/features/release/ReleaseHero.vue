<script setup lang="ts">
import { computed } from "vue";

import type { ReleaseView } from "@/shared/ipc";
import type { IconName } from "@/shared/ui/icons";
import type { MenuItem } from "@/shared/ui/menu";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiMenuButton from "@/shared/ui/UiMenuButton.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";

import type { PrimaryAction } from "./release-action";

type HeroAction = {
  key: string;
  label: string;
  icon: IconName;
  danger?: boolean;
  run: () => void;
};

const props = defineProps<{
  view: ReleaseView;
  state: { label: string; tone: PillTone };
  meta: readonly string[];
  primary: PrimaryAction;
  primaryIcon: IconName;
  primaryBusy: boolean;
  menu: readonly HeroAction[];
  discogsUrl: string | undefined;
  libraryFolder: string | undefined;
  /** Desktop only: revealing a path needs the shell. Hidden in the browser. */
  canRevealFolder?: boolean;
}>();

const emit = defineEmits<{ primary: []; openDiscogs: []; openLibrary: []; close: [] }>();

const menuItems = computed<MenuItem[]>(() =>
  props.menu.map(({ key, label, icon, danger }) => {
    const item: MenuItem = { key, label, icon };
    if (danger === true) {
      item.danger = true;
    }
    return item;
  }),
);

const choose = (key: string) => {
  const action = props.menu.find((each) => each.key === key);
  if (action === undefined) {
    return;
  }
  action.run();
  emit("close");
};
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
      <div class="title-row">
        <h1 id="release-title" class="title">{{ view.release.title }}</h1>
        <span v-if="discogsUrl || (libraryFolder && canRevealFolder)" class="title-links">
          <button
            v-if="discogsUrl"
            type="button"
            class="title-link"
            aria-label="Open on Discogs"
            @click="emit('openDiscogs')"
          >
            <UiIcon name="album" size="sm" />
          </button>
          <button
            v-if="libraryFolder && canRevealFolder"
            type="button"
            class="title-link"
            aria-label="Show album folder"
            @click="emit('openLibrary')"
          >
            <UiIcon name="folder" size="sm" />
          </button>
        </span>
      </div>

      <ul v-if="meta.length > 0" class="meta" aria-label="Release details">
        <li v-for="line in meta" :key="line">{{ line }}</li>
      </ul>
    </div>
    <div class="actions">
      <div class="action-cluster">
        <UiButton
          v-if="primary.kind !== 'none'"
          class="primary-action"
          variant="primary"
          size="md"
          :icon="primaryIcon"
          :busy="primaryBusy"
          @click="emit('primary')"
        >
          {{ primary.label }}
        </UiButton>
        <UiMenuButton label="More actions" variant="default" :items="menuItems" @select="choose" />
      </div>
    </div>
  </article>
</template>

<style scoped>
.hero {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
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

.title-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.title {
  margin: 0;
  font-size: var(--font-size-title-1);
  line-height: var(--line-height-title-1);
  font-weight: var(--font-weight-semibold);
  overflow-wrap: anywhere;
}

.title-links {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2xs);
}

.title-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  inline-size: 1.75rem;
  block-size: 1.75rem;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-fg-2);
  cursor: pointer;
}

.title-link:hover {
  background-color: var(--color-panel-2);
  color: var(--color-accent);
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
  place-self: start end;
}

.action-cluster {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  max-width: 100%;
}

.primary-action {
  flex: none;
}

/* UiButton uses min-height only; cap height so it lines up with the square more control. */
.action-cluster :deep(.primary-action.button) {
  box-sizing: border-box;
  height: var(--size-control-md);
  min-height: var(--size-control-md);
}

/* Narrow: the classic mobile release header — full-width square artwork, then everything else beneath it. The card
   keeps the art edge-to-edge (clipped by its own radius); the text and actions get the padding instead. */
@media (width < 56.25rem) {
  .hero {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-md);
    padding: 0 0 var(--space-md);
  }

  /* Full-bleed art: its top corners take the card's radius, the bottom stays square where the details begin. The hero
     itself must not clip, because the overflow menu hangs below the action row. */
  .hero > .cover {
    inline-size: 100%;
    block-size: auto;
    aspect-ratio: 1;
    border-start-start-radius: var(--radius-md);
    border-start-end-radius: var(--radius-md);
    border-end-start-radius: 0;
    border-end-end-radius: 0;
  }

  .body,
  .actions {
    padding-inline: var(--space-md);
  }

  /* The detail chips wrap rather than forcing the body column wider than the phone. */
  .meta li {
    white-space: normal;
  }

  .title {
    font-size: var(--font-size-title-2);
    line-height: var(--line-height-title-2);
  }

  .title-link {
    inline-size: var(--size-tap);
    block-size: var(--size-tap);
  }

  .actions {
    grid-column: 1;
    place-self: stretch;
  }

  .action-cluster {
    inline-size: 100%;
    justify-content: flex-end;
    gap: var(--space-lg);
  }

  /* The primary action takes the room: a wide Download beside the 44px overflow button. */
  .action-cluster :deep(.primary-action) {
    flex: 1 1 auto;
  }

  .action-cluster :deep(.primary-action.button) {
    height: var(--size-tap);
  }
}
</style>
