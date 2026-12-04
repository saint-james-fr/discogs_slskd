<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, nextTick, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { signOut } from "@/app/auth";
import { settingsQuery } from "@/app/queries";
import { inShell } from "@/shared/ipc/transport";
import ConnectionsPanel from "@/shared/settings/ConnectionsPanel.vue";
import DangerZone from "@/shared/settings/DangerZone.vue";
import DiagnosticsSection from "@/shared/settings/DiagnosticsSection.vue";
import DiscogsSection from "@/shared/settings/DiscogsSection.vue";
import FoldersSection from "@/shared/settings/FoldersSection.vue";
import HuntingSection from "@/shared/settings/HuntingSection.vue";
import JobsSection from "@/shared/settings/JobsSection.vue";
import LibraryToolsSection from "@/shared/settings/LibraryToolsSection.vue";
import ProfileSection from "@/shared/settings/ProfileSection.vue";
import QualitySection from "@/shared/settings/QualitySection.vue";
import SoulseekSection from "@/shared/settings/SoulseekSection.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import { useScrollEdges } from "@/shared/ui/scroll-edges";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

const route = useRoute();
const router = useRouter();
const settings = useQuery(settingsQuery);
const view = computed(() => settings.data.value);

/**
 * One section at a time behind a vertical subnav, with an `Advanced` divider before the two that can break things.
 */
const SECTIONS = [
  { key: "connections", label: "Connections" },
  { key: "discogs", label: "Discogs" },
  { key: "soulseek", label: "Soulseek" },
  { key: "hunting", label: "Hunting rules" },
  { key: "quality", label: "Quality" },
  { key: "folders", label: "Folders" },
  { key: "tools", label: "Scan reports" },
] as const;

/** Daemon browser only — desktop has no login account. */
const PROFILE = { key: "profile", label: "Profile" } as const;

const ADVANCED = [
  { key: "jobs", label: "Jobs" },
  { key: "diagnostics", label: "Diagnostics" },
  { key: "danger", label: "Danger zone" },
] as const;

type SectionKey =
  (typeof SECTIONS)[number]["key"] | (typeof PROFILE)["key"] | (typeof ADVANCED)[number]["key"];

const isSection = (value: unknown): value is SectionKey =>
  typeof value === "string" && [...SECTIONS, PROFILE, ...ADVANCED].some((section) => section.key === value);

/** Which section is open. In the address, so a link to "the hunting rules" or to Diagnostics is a real link. */
const open = computed((): SectionKey => {
  const named = route.query.section;
  if (named === "profile" && inShell()) {
    return "connections";
  }
  return isSection(named) ? named : "connections";
});

const show = (key: SectionKey) => {
  void router.push({ query: { ...route.query, section: key } });
};

/** Only a browser has a session to end; the desktop window has no login. */
const onSignOut = () => {
  void signOut();
};

/**
 * The section subnav is a horizontal strip on a phone; a deep link to a section near its end must bring that section
 * into view, and the strip fades the edge that continues rather than cutting a chip mid-word.
 */
const subnav = ref<HTMLElement | null>(null);
const subnavEdges = useScrollEdges(subnav);

watch(
  open,
  async () => {
    await nextTick();
    const strip = subnav.value;
    const active = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!strip || !active) {
      return;
    }
    const offset =
      active.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
    strip.scrollLeft = offset - (strip.clientWidth - active.clientWidth) / 2;
    subnavEdges.update();
  },
  { immediate: true },
);
</script>

<template>
  <section class="settings-page" aria-labelledby="settings-title" :aria-busy="settings.isPending.value">
    <UiPageHeader
      eyebrow="App"
      title="Settings"
      title-id="settings-title"
      description="Connections, library, automation and recovery."
    />
    <UiSkeleton v-if="settings.isPending.value" shape="text" :lines="6" />
    <UiEmptyState
      v-else-if="!view"
      icon="alert"
      role="alert"
      title="Could not read the settings"
      body="The app's store did not answer."
    />
    <div v-else class="layout">
      <nav
        ref="subnav"
        class="subnav"
        aria-label="Settings sections"
        :data-scroll-start="subnavEdges.start.value ? '' : undefined"
        :data-scroll-end="subnavEdges.end.value ? '' : undefined"
        @scroll.passive="subnavEdges.update"
      >
        <button
          v-for="section in SECTIONS"
          :key="section.key"
          type="button"
          class="subnav-item"
          :aria-current="open === section.key ? 'page' : undefined"
          @click="show(section.key)"
        >
          {{ section.label }}
        </button>
        <button
          v-if="!inShell()"
          type="button"
          class="subnav-item"
          :aria-current="open === PROFILE.key ? 'page' : undefined"
          @click="show(PROFILE.key)"
        >
          {{ PROFILE.label }}
        </button>
        <p class="subnav-divider">Advanced</p>
        <button
          v-for="section in ADVANCED"
          :key="section.key"
          type="button"
          class="subnav-item"
          :aria-current="open === section.key ? 'page' : undefined"
          @click="show(section.key)"
        >
          {{ section.label }}
        </button>
        <button v-if="!inShell()" type="button" class="subnav-item" @click="onSignOut">Sign out</button>
      </nav>

      <div class="panels">
        <ConnectionsPanel v-if="open === 'connections'" />
        <DiscogsSection
          v-else-if="open === 'discogs'"
          :connected="view.discogsConnected"
          :username="view.discogsUsername"
        />
        <SoulseekSection v-else-if="open === 'soulseek'" :settings="view" />
        <HuntingSection v-else-if="open === 'hunting'" :preferences="view.preferences" />
        <QualitySection v-else-if="open === 'quality'" :preferences="view.preferences" />
        <FoldersSection v-else-if="open === 'folders'" :saved="view.folders" />

        <LibraryToolsSection v-else-if="open === 'tools'" />
        <ProfileSection v-else-if="open === 'profile' && !inShell()" />
        <JobsSection v-else-if="open === 'jobs'" />
        <DiagnosticsSection v-else-if="open === 'diagnostics'" />
        <DangerZone v-else-if="open === 'danger'" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.settings-page {
  display: grid;
  gap: var(--space-lg);
}

.layout {
  display: grid;
  grid-template-columns: 12rem minmax(0, 48rem);
  align-items: start;
  gap: var(--space-2xl);
}

.subnav {
  position: sticky;
  inset-block-start: var(--space-lg);
  display: grid;
  gap: var(--space-2xs);
}

.subnav-item {
  padding: var(--space-xs) var(--space-md);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-fg-2);
  font: inherit;
  text-align: start;
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.subnav-item:hover {
  background-color: var(--color-hover);
  color: var(--color-fg);
}

.subnav-item[aria-current="page"] {
  background-color: var(--color-selected);
  color: var(--color-fg);
  font-weight: var(--font-weight-medium);
}

/* The divider is a label, not a heading: it names a group of buttons and nothing in the page's outline turns on it. */
.subnav-divider {
  margin: var(--space-md) 0 var(--space-2xs);
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  letter-spacing: var(--tracking-caps);
  text-transform: uppercase;
}

.panels {
  display: grid;
  gap: var(--space-2xl);
  min-width: 0;
}

/* Narrow: the section subnav becomes a scrolling row above the panel, so the panel keeps the full width. */
@media (width < 56.25rem) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-lg);
  }

  .subnav {
    position: static;
    display: flex;
    gap: var(--space-2xs);
    overflow-x: auto;
    padding-block-end: var(--space-2xs);
    border-block-end: var(--border-hairline) solid var(--color-line);
    scrollbar-width: none;
  }

  .subnav-item {
    flex: 0 0 auto;
    min-height: var(--size-tap);
    padding-inline: var(--space-md);
    white-space: nowrap;
  }

  .subnav[data-scroll-start] {
    mask-image: linear-gradient(to right, transparent, currentcolor var(--space-lg));
  }

  .subnav[data-scroll-end] {
    mask-image: linear-gradient(to left, transparent, currentcolor var(--space-lg));
  }

  .subnav[data-scroll-start][data-scroll-end] {
    mask-image: linear-gradient(
      to right,
      transparent,
      currentcolor var(--space-lg),
      currentcolor calc(100% - var(--space-lg)),
      transparent
    );
  }

  .subnav-divider {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    margin: 0;
    padding: 0 var(--space-sm);
    border: 0;
  }
}
</style>
