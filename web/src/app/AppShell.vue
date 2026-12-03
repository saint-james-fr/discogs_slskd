<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink, RouterView, useRoute, useRouter, type RouteLocationRaw } from "vue-router";

import { LANE_ORDER, lanes as laneText, countForLane } from "@/features/needs-you/lane-text";
import { manualState } from "@/features/manual/manual-store";
import { engineLight } from "./engine-light";
import type { IconName } from "@/shared/ui/icons";
import CommandPalette from "@/features/palette/CommandPalette.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiKbd from "@/shared/ui/UiKbd.vue";
import UiNavBranch, { type NavLeaf } from "@/shared/ui/UiNavBranch.vue";
import UiNavItem from "@/shared/ui/UiNavItem.vue";

import { ensureMaintenanceOpListener } from "@/features/library/maintenance-op-store";

import { listLink } from "./list-memory";
import { appInfoQuery, engineStatusQuery, handlingQuery, needsYouQuery, railCountsQuery } from "./queries";
import TransferDock from "./TransferDock.vue";

ensureMaintenanceOpListener();

const route = useRoute();
const router = useRouter();

type FootLink = { name: string; label: string; icon: IconName };

/**
 * About the app, not a place you work: Statistics, Help and Settings sit at the rail's foot, as in the reference app.
 * `name` is the route name, so the item stays marked on its own page.
 */
const FOOT: readonly FootLink[] = [
  { name: "statistics", label: "Statistics", icon: "chart" },
  { name: "help", label: "Help", icon: "help" },
  { name: "settings", label: "Settings", icon: "sliders" },
];

/**
 * Every ⌘-digit page, in the order the reference app numbers them. The rail prints no shortcuts; this table is the
 * one place the numbers live, and it reaches the same addresses the rail does.
 */
const shortcuts = computed((): readonly { shortcut: string; to: RouteLocationRaw }[] => [
  { shortcut: "Meta+1", to: listLink("library") },
  { shortcut: "Meta+2", to: { name: "needs-you" } },
  { shortcut: "Meta+3", to: { name: "auto" } },
  { shortcut: "Meta+4", to: { name: "transfers" } },
  { shortcut: "Meta+5", to: { name: "manual-search" } },
  { shortcut: "Meta+6", to: { name: "statistics" } },
  { shortcut: "Meta+8", to: { name: "settings" } },
]);

const appInfo = useQuery(appInfoQuery);
const railCounts = useQuery(railCountsQuery);
const needsYouData = useQuery(needsYouQuery);
const handling = useQuery(handlingQuery);

/**
 * The dev flows' badge: which store and library this run is on. `real` reads as "live" and turns the badge loud,
 * because a dev window on the live store or the live folders must never look like the app you use.
 */
const devBadge = computed(() => {
  const info = appInfo.data.value;
  if (!info?.dev) {
    return null;
  }
  const word = (axis: string) => (axis === "real" ? "live" : axis);
  const store = word(info.dev.store);
  const library = word(info.dev.library);
  return {
    text: `DEV · store ${store} · library ${library}`,
    live: store === "live" || library === "live",
    title: `${info.dev.mode} run · ${info.dataDir}`,
  };
});

/**
 * The rail, grouped the way the reference app groups it: three branches you work in, then the ones about the app.
 * The grouping is the point — it is what makes Wantlist a destination rather than a filter on Collection, and what
 * puts the three hunt stages together instead of in a list of nine equal links.
 *
 * Each leaf keeps its own count: "Collection 170 · Wantlist 4" says two lists, where one group total says neither.
 */
const library = computed((): NavLeaf[] => {
  const scopes = railCounts.data.value?.facets.scopes ?? [];
  const countOf = (scope: string) => scopes.find((facet) => facet.value === scope)?.count ?? 0;
  return [
    {
      label: "Collection",
      to: listLink("library"),
      count: countOf("collection"),
    },
    { label: "Wantlist", to: listLink("wantlist"), count: countOf("wantlist") },
    // Discogs releases filed under neither list: a destination of its own, like the wantlist.
    { label: "Other", to: listLink("other"), count: countOf("other") },
    { label: "Maintenance", to: { name: "library-maintenance" } },
  ];
});

/** The two statuses the Active hunts page lists: a release still looking, or one with sources waiting to be taken. */
const huntIsLive = computed(() => {
  const statuses = railCounts.data.value?.facets.statuses ?? [];
  return statuses.some(
    (facet) => (facet.value === "hunting" || facet.value === "candidates_found") && facet.count > 0,
  );
});

const hunt = computed((): NavLeaf[] => [
  { label: "Active hunts", to: { name: "hunts" }, live: huntIsLive.value },
  // The manual page owns its own running flag; the rail reads it rather than polling a second source.
  { label: "Manual search", to: { name: "manual-search" }, live: manualState.searching },
  { label: "Transfers", to: { name: "transfers" } },
  { label: "Handling", to: { name: "handling" }, count: handling.data.value?.length ?? 0 },
  { label: "Auto", to: { name: "auto" } },
]);

/** One leaf per lane, each its own address, each with the count that lane's own page lists. */
const needsYou = computed((): NavLeaf[] => {
  const view = needsYouData.data.value;
  if (!view) {
    return [];
  }
  return LANE_ORDER.map((lane) => ({
    label: laneText[lane].label,
    to: { name: "needs-you", params: { lane } },
    count: countForLane(view, lane),
  }));
});

const engine = useQuery(engineStatusQuery);

/** The engine is a light, not a destination: green connected, orange starting, red not working. */
const light = computed(() => engineLight(engine.data.value, engine.isError.value));

/** The ⌘K palette: opened from anywhere in the shell, closed by Escape or by picking a result. */
const paletteOpen = ref(false);

const onKeydown = (event: KeyboardEvent) => {
  // `code`, not `key`: K is the same physical key on every layout.
  if (event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && event.code === "KeyK") {
    event.preventDefault();
    paletteOpen.value = !paletteOpen.value;
    return;
  }
  if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.repeat) {
    return;
  }
  // `code`, not `key`: ⌘1 is the same physical key on every layout, including AZERTY where `key` is "&".
  const digit = event.code.replace("Digit", "");
  const destination = shortcuts.value.find((entry) => entry.shortcut === `Meta+${digit}`);
  if (destination) {
    event.preventDefault();
    void router.push(destination.to);
  }
};

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="shell">
    <nav class="rail" aria-label="Main" data-tauri-drag-region>
      <RouterLink class="brand" :to="listLink('library')" aria-label="darksoulseek — Collection">
        <img class="brand-logo" src="/logo.png" alt="" width="28" height="28" />
        <span class="brand-name">darksoulseek</span>
      </RouterLink>
      <p v-if="devBadge" class="dev-badge" :data-live="devBadge.live" :title="devBadge.title">
        {{ devBadge.text }}
      </p>
      <button
        type="button"
        class="rail-search"
        aria-label="Search releases and tracks"
        aria-keyshortcuts="Meta+K"
        @click="paletteOpen = true"
      >
        <UiIcon name="search" size="sm" />
        <span class="rail-search-label">Search</span>
        <UiKbd keys="⌘K" />
      </button>
      <UiNavBranch
        label="Library"
        icon="library"
        :leaves="library"
        :current="
          route.name === 'library' ||
          route.name === 'wantlist' ||
          route.name === 'other' ||
          route.name === 'release'
        "
      />
      <UiNavBranch
        label="Hunt"
        icon="download"
        :leaves="hunt"
        :current="['manual-search', 'transfers', 'handling', 'auto'].includes(String(route.name))"
      />
      <UiNavBranch
        label="Needs you"
        icon="alert"
        :leaves="needsYou"
        :current="route.name === 'needs-you'"
        :default-open="route.name === 'needs-you'"
        auto-collapse
      />
      <div class="foot">
        <RouterLink
          v-for="link in FOOT"
          :key="link.name"
          v-slot="{ href, navigate }"
          :to="{ name: link.name }"
          custom
        >
          <UiNavItem
            :label="link.label"
            :icon="link.icon"
            :href="href"
            :current="route.name === link.name"
            @click="navigate"
          />
        </RouterLink>
      </div>
      <!-- The engine is a light, not a page: it says connected / starting / offline, and opens the settings where
           the engine, its account and its fixes live. -->
      <RouterLink
        v-slot="{ href, navigate }"
        :to="{ name: 'settings', query: { section: 'soulseek' } }"
        custom
      >
        <a
          class="engine"
          :href="href"
          :title="light.title"
          :aria-label="`Soulseek engine: ${light.word}`"
          @click="navigate"
        >
          <span class="engine-dot" :data-state="light.state" aria-hidden="true" />
          <span class="engine-name">Soulseek</span>
          <span class="engine-word">{{ light.word }}</span>
        </a>
      </RouterLink>
    </nav>
    <main class="content" tabindex="-1">
      <RouterView />
    </main>
    <TransferDock />
    <CommandPalette :open="paletteOpen" @close="paletteOpen = false" />
  </div>
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: var(--size-rail) minmax(0, 1fr);
  min-height: 100vh;
}

/* Stays in view while the page scrolls, so the Soulseek status at its foot is always visible. */
.rail {
  position: sticky;
  inset-block-start: 0;
  display: flex;
  flex-direction: column;
  height: 100vh;
  gap: var(--space-md);

  /* Top padding lives on .brand so the word sits on the same row as page titles. */
  padding: 0 var(--space-md) var(--space-md);
  border-inline-end: var(--border-hairline) solid var(--color-line);
  background-color: var(--color-chrome);
  overflow-y: auto;
}

.brand {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-height: var(--size-drag-zone);
  margin-block-end: var(--space-2xs);
  padding-inline: var(--space-sm);
  border-radius: var(--radius-sm);
  color: var(--color-fg);
  text-decoration: none;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.brand:hover {
  background-color: var(--color-hover);
}

.brand-logo {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  object-fit: cover;
}

.brand-name {
  overflow: hidden;
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-callout);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Search is a place in the rail, not a hidden shortcut: the same ⌘K palette, discoverable. */
.rail-search {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  width: 100%;
  min-height: var(--size-control-md);
  padding: 0 var(--space-md);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-2);
  color: var(--color-fg-3);
  font: inherit;
  font-size: var(--font-size-callout);
  text-align: start;
}

.rail-search:hover {
  background-color: var(--color-panel-3);
  color: var(--color-fg-2);
}

.rail-search-label {
  flex: 1;
  min-width: 0;
}

/* A dev run says which store and folders it is on; the live ones turn it orange. */
.dev-badge {
  margin: 0;
  padding: var(--space-2xs) var(--space-sm);
  border: var(--border-hairline) dashed var(--color-line);
  border-radius: var(--radius-sm);
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
  letter-spacing: var(--tracking-caps);
  text-align: center;
}

.dev-badge[data-live="true"] {
  border-color: var(--color-quality-below-line);
  background-color: var(--color-quality-below-soft);
  color: var(--color-quality-below);
}

/* The engine's light: a dot and a word, the reason in the title, the fixes one click away in Settings. */
.engine {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-height: var(--size-control-sm);
  padding-inline: var(--space-md);
  border-radius: var(--radius-sm);
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
  text-decoration: none;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.engine:hover {
  background-color: var(--color-hover);
}

.engine-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: var(--radius-pill);
  background-color: var(--color-fg-3);
}

.engine-dot[data-state="ok"] {
  background-color: var(--color-ok);
}

.engine-dot[data-state="warn"] {
  background-color: var(--color-warn);
}

.engine-dot[data-state="bad"] {
  background-color: var(--color-bad);
}

.engine-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.foot {
  display: grid;
  gap: var(--space-2xs);
  margin-block-start: auto;
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.content {
  display: grid;
  align-content: start;
  gap: var(--space-lg);
  min-width: 0;
  outline: none;

  /* Leave the fixed bottom chrome its own room: the last row must be reachable, not under the transport strip. */
  padding: 0 var(--space-2xl) calc(var(--space-2xl) + 2 * var(--size-control-sm));
}
</style>
