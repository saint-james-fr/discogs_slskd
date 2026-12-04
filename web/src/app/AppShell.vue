<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, RouterView, useRoute, useRouter, type RouteLocationRaw } from "vue-router";

import { LANE_ORDER, lanes as laneText, countForLane } from "@/features/needs-you/lane-text";
import { manualState } from "@/features/manual/manual-store";
import type { IconName } from "@/shared/ui/icons";
import CommandPalette from "@/features/palette/CommandPalette.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiIconButton from "@/shared/ui/UiIconButton.vue";
import UiKbd from "@/shared/ui/UiKbd.vue";
import UiNavBranch, { type NavLeaf } from "@/shared/ui/UiNavBranch.vue";
import UiNavItem from "@/shared/ui/UiNavItem.vue";

import { ensureMaintenanceOpListener } from "@/features/library/maintenance-op-store";

import { listLink } from "./list-memory";
import { appInfoQuery, handlingQuery, needsYouQuery, railCountsQuery } from "./queries";
import TransferDock from "./TransferDock.vue";
import { useShellDrawer } from "./use-shell-drawer";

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

/** The three rail branches, by the id the accordion uses. */
type BranchId = "library" | "hunt" | "needs-you";

const BRANCHES: readonly BranchId[] = ["library", "hunt", "needs-you"];

/** Which branch owns each page, including pages that are not a leaf of it (a release is in the Library). */
const branchOf = computed((): BranchId | null => {
  const name = String(route.name);
  if (["library", "wantlist", "other", "release", "library-maintenance"].includes(name)) {
    return "library";
  }
  if (["hunts", "manual-search", "transfers", "handling", "auto"].includes(name)) {
    return "hunt";
  }
  return name === "needs-you" ? "needs-you" : null;
});

const {
  open: navOpen,
  rail,
  narrow,
  openDrawer,
  close: closeNav,
  closeWithoutFocus: closeNavWithoutFocus,
  onKeydown: onDrawerKeydown,
} = useShellDrawer();

/**
 * What the rail shows. The desktop rail keeps every branch open and lets each one close on its own; the narrow
 * drawer is an accordion — the page's own branch open, the others folded — because all three branches at touch size
 * are taller than a phone. One state for both, so a resize across the breakpoint cannot leave the drawer taller than
 * the viewport it just became.
 */
const openBranches = ref(new Set<BranchId>(BRANCHES));
const isBranchOpen = (branch: BranchId) => openBranches.value.has(branch);

watch(narrow, (isNarrow) => {
  openBranches.value = isNarrow ? new Set(branchOf.value ? [branchOf.value] : []) : new Set(BRANCHES);
});

watch(branchOf, (branch) => {
  if (narrow.value) {
    openBranches.value = new Set(branch ? [branch] : []);
  } else if (branch && !openBranches.value.has(branch)) {
    // The desktop rail reopens the branch a page belongs to, as it always did.
    openBranches.value = new Set([...openBranches.value, branch]);
  }
});

const toggleBranch = (branch: BranchId) => {
  const next = new Set(openBranches.value);
  if (next.has(branch)) {
    next.delete(branch);
  } else {
    if (narrow.value) {
      next.clear();
    }
    next.add(branch);
  }
  openBranches.value = next;
};

/**
 * The narrow layout's title: the rail's own words, so the bar above the page and the destination in the drawer never
 * disagree. A release is the one page named by its content, not by a section.
 */
const SECTION: Readonly<Record<string, string>> = {
  library: "Collection",
  wantlist: "Wantlist",
  other: "Other",
  "library-maintenance": "Maintenance",
  release: "Release",
  hunts: "Active hunts",
  "manual-search": "Search",
  transfers: "Transfers",
  handling: "Handling",
  auto: "Auto",
  "needs-you": "Needs you",
  statistics: "Statistics",
  help: "Help",
  settings: "Settings",
};

const section = computed(() => SECTION[String(route.name)] ?? "darksoulseek");

/** The ⌘K palette: opened from anywhere in the shell, closed by Escape or by picking a result. */
const paletteOpen = ref(false);

/** The palette is a sheet of its own: the drawer closes first, so the two layers never share a screen. */
const openSearch = () => {
  closeNavWithoutFocus();
  paletteOpen.value = true;
};

/** Leaving a page closes the drawer without pulling focus back into the page it just left, and the palette with it. */
watch(
  () => route.fullPath,
  () => {
    closeNavWithoutFocus();
    paletteOpen.value = false;
  },
);

const onKeydown = (event: KeyboardEvent) => {
  // Escape and Tab belong to the open drawer; every other shortcut keeps working from the page.
  if (onDrawerKeydown(event)) {
    return;
  }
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
  <div class="shell" :data-nav-open="navOpen ? '' : undefined">
    <!-- Narrow layout only: the rail is off-canvas, so its two jobs (search and navigation) live here. -->
    <header class="topbar" data-tauri-drag-region>
      <UiIconButton
        icon="menu"
        label="Open navigation"
        aria-controls="main-nav"
        :aria-expanded="navOpen ? 'true' : 'false'"
        @click="void openDrawer()"
      />
      <span class="topbar-title" data-tauri-drag-region>{{ section }}</span>
      <UiIconButton icon="search" label="Search releases and tracks" @click="openSearch" />
    </header>
    <div v-if="navOpen" class="nav-scrim" aria-hidden="true" @click="closeNav" />
    <nav
      id="main-nav"
      ref="rail"
      class="rail"
      aria-label="Main"
      data-tauri-drag-region
      :data-open="navOpen ? '' : undefined"
    >
      <div class="rail-head">
        <RouterLink class="brand" :to="listLink('library')" aria-label="darksoulseek — Collection">
          <img class="brand-logo" src="/logo.png" alt="" width="28" height="28" />
          <span class="brand-name">darksoulseek</span>
        </RouterLink>
        <UiIconButton class="rail-close" icon="x" label="Close navigation" @click="closeNav" />
      </div>
      <p v-if="devBadge" class="dev-badge" :data-live="devBadge.live" :title="devBadge.title">
        {{ devBadge.text }}
      </p>
      <button
        type="button"
        class="rail-search"
        aria-label="Search releases and tracks"
        aria-keyshortcuts="Meta+K"
        @click="openSearch"
      >
        <UiIcon name="search" size="sm" />
        <span class="rail-search-label">Search</span>
        <UiKbd keys="⌘K" />
      </button>
      <div class="rail-nav">
        <UiNavBranch
          label="Library"
          icon="library"
          :leaves="library"
          :current="branchOf === 'library'"
          :expanded="isBranchOpen('library')"
          @toggle="toggleBranch('library')"
        />
        <UiNavBranch
          label="Hunt"
          icon="download"
          :leaves="hunt"
          :current="branchOf === 'hunt'"
          :expanded="isBranchOpen('hunt')"
          @toggle="toggleBranch('hunt')"
        />
        <UiNavBranch
          label="Needs you"
          icon="alert"
          :leaves="needsYou"
          :current="branchOf === 'needs-you'"
          :expanded="isBranchOpen('needs-you')"
          @toggle="toggleBranch('needs-you')"
        />
      </div>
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

/* Narrow layout only; the rail carries both jobs at desktop. */
.topbar,
.nav-scrim {
  display: none;
}

.rail-head {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.rail-close {
  display: none;
}

/* Stays in view while the page scrolls. */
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

/* The branches are one region: the desktop rail scrolls as a whole; the narrow drawer scrolls only here, so the
   header and the foot never leave the screen. */
.rail-nav {
  display: grid;
  gap: var(--space-md);
  align-content: start;
}

.brand {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-height: 32px;
  margin-block: var(--space-sm) var(--space-2xs);
  padding-inline: var(--space-md);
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

/* Below the one shell breakpoint: no rail beside the page, an off-canvas drawer, and a top bar that still reaches
   Search without a keyboard. The desktop rules above stay exactly as they are; this is a second layout mode. */
@media (width < 56.25rem) {
  .shell {
    display: block;
    min-height: 100dvh;
  }

  .topbar {
    position: sticky;
    z-index: var(--z-dock);
    inset-block-start: 0;
    display: flex;
    align-items: center;
    gap: var(--space-md);
    min-height: calc(var(--size-drag-zone) + env(safe-area-inset-top));
    padding: env(safe-area-inset-top) var(--space-md) 0;
    border-block-end: var(--border-hairline) solid var(--color-line);
    background-color: var(--color-chrome);
  }

  .topbar-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-size: var(--font-size-title-3);
    font-weight: var(--font-weight-semibold);
    line-height: var(--line-height-title-3);
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .nav-scrim {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay);
    display: block;
    background-color: var(--color-scrim);
    backdrop-filter: var(--blur-vibrancy);
  }

  .rail {
    position: fixed;
    z-index: var(--z-overlay);
    inset-block: 0;
    inset-inline-start: 0;
    inline-size: min(var(--size-rail), 86vw);
    block-size: 100dvh;
    padding: env(safe-area-inset-top) var(--space-md) calc(var(--space-md) + env(safe-area-inset-bottom));
    border-inline-end: var(--border-hairline) solid var(--color-line);
    background-color: var(--color-chrome);
    box-shadow: var(--shadow-lg);
    visibility: hidden;
    transform: translateX(-100%);
    transition:
      transform var(--duration-normal) var(--ease-drawer),
      visibility 0s linear var(--duration-normal);

    /* The drawer is the viewport: its contents fit inside it, and only the branch list scrolls. */
    overflow: hidden;
  }

  .rail[data-open] {
    visibility: visible;
    transform: none;
    transition:
      transform var(--duration-normal) var(--ease-drawer),
      visibility 0s;
  }

  /* Search, close and every destination are finger-sized in the drawer. */
  .rail-close {
    display: inline-flex;
    margin-inline-start: auto;
  }

  .brand {
    min-height: var(--size-tap);
    padding-inline: var(--space-sm);
  }

  .brand-logo {
    inline-size: 24px;
    block-size: 24px;
  }

  .rail-search {
    min-height: var(--size-tap);
  }

  /* No keyboard on a phone: the shortcut hint is desktop noise in the drawer. */
  .rail-search :deep(.kbd) {
    display: none;
  }

  /* The one scroller in the drawer. It only moves when the open branch's own leaves are taller than a short screen
     (the eight Needs you lanes at 568px); the header and the foot stay put. */
  .rail-nav {
    flex: 1;
    min-block-size: 0;
    margin-inline: calc(-1 * var(--space-xs));
    padding-inline: var(--space-xs);
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  /* Three across, icon over label: the foot is what a thumb reaches for, and three stacked rows were the height
     that pushed Settings below the fold. */
  .foot {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    margin-block-start: 0;
    padding-block-start: var(--space-sm);
  }

  .foot :deep(.nav-item) {
    flex-direction: column;
    justify-content: center;
    gap: var(--space-2xs);
    min-height: var(--size-tap);
    padding: var(--space-2xs) var(--space-xs);
    font-size: var(--font-size-caption);
    line-height: var(--line-height-caption);
    text-align: center;
  }

  .foot :deep(.nav-item .label) {
    flex: none;
  }

  .content {
    gap: var(--space-md);
    padding: 0 var(--space-lg) calc(var(--space-3xl) + 2 * var(--size-tap) + env(safe-area-inset-bottom));
  }
}
</style>
