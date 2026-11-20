<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink, RouterView, useRoute, useRouter, type RouteLocationRaw } from "vue-router";

import { LANE_ORDER, lanes as laneText, countForLane } from "@/features/needs-you/lane-text";
import type { SeverityDto } from "@/shared/ipc";
import type { IconName } from "@/shared/ui/icons";
import CommandPalette from "@/features/palette/CommandPalette.vue";
import UiNavBranch, { type NavLeaf } from "@/shared/ui/UiNavBranch.vue";
import UiNavItem from "@/shared/ui/UiNavItem.vue";
import UiNotice from "@/shared/ui/UiNotice.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";

import { engineStatusQuery, handlingQuery, needsYouQuery, railCountsQuery } from "./queries";
import TransferDock from "./TransferDock.vue";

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
const SHORTCUTS: readonly { shortcut: string; to: RouteLocationRaw }[] = [
  { shortcut: "Meta+1", to: { name: "library" } },
  { shortcut: "Meta+2", to: { name: "needs-you" } },
  { shortcut: "Meta+3", to: { name: "auto" } },
  { shortcut: "Meta+4", to: { name: "transfers" } },
  { shortcut: "Meta+5", to: { name: "manual-search" } },
  { shortcut: "Meta+6", to: { name: "statistics" } },
  { shortcut: "Meta+8", to: { name: "settings" } },
];

const railCounts = useQuery(railCountsQuery);
const needsYouData = useQuery(needsYouQuery);
const handling = useQuery(handlingQuery);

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
      to: { name: "library" },
      count: countOf("collection"),
    },
    { label: "Wantlist", to: { name: "wantlist" }, count: countOf("wantlist") },
    // Discogs releases filed under neither list: a destination of its own, like the wantlist.
    { label: "Other", to: { name: "other" }, count: countOf("other") },
  ];
});

const hunt = computed((): NavLeaf[] => [
  { label: "Search", to: { name: "manual-search" } },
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

const severity = {
  ok: { label: "Soulseek ready", tone: "ok" },
  pending: { label: "Soulseek connecting", tone: "info" },
  fail: { label: "Soulseek needs you", tone: "bad" },
} as const satisfies Record<SeverityDto, { label: string; tone: PillTone }>;

const engine = useQuery(engineStatusQuery);

/** Searches wait while the engine is not ready. The rail carries the pill; the reason is a banner on the page,
 * because a paragraph wedged into the sidebar is too narrow to read. */
const engineLine = computed(() => {
  if (engine.isError.value) {
    return { ...severity.fail, detail: "The app could not read the Soulseek status." };
  }
  const status = engine.data.value;
  return status && { ...severity[status.severity], detail: status.detail };
});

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
  const destination = SHORTCUTS.find((entry) => entry.shortcut === `Meta+${digit}`);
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
      <UiNavBranch label="Needs you" icon="alert" :leaves="needsYou" :current="route.name === 'needs-you'" />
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
      <div v-if="engineLine" class="engine" role="status" aria-label="Soulseek status">
        <UiPill :tone="engineLine.tone">{{ engineLine.label }}</UiPill>
      </div>
    </nav>
    <main class="content" tabindex="-1">
      <UiNotice
        v-if="engineLine?.detail && engineLine.tone !== 'ok'"
        :tone="engineLine.tone"
        :title="engineLine.label"
      >
        <template #actions>
          <RouterLink :to="{ name: 'settings', query: { section: 'connections' } }" class="fix"
            >Open Settings</RouterLink
          >
        </template>
        {{ engineLine.detail }}
      </UiNotice>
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
  padding: var(--size-drag-zone) var(--space-md) var(--space-md);
  border-inline-end: var(--border-hairline) solid var(--color-line);
  background-color: var(--color-chrome);
  overflow-y: auto;
}

.foot {
  display: grid;
  gap: var(--space-2xs);
  margin-block-start: auto;
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.engine {
  display: grid;
  justify-items: start;
  gap: var(--space-xs);
  padding-block-start: var(--space-sm);
}

.content {
  display: grid;
  align-content: start;
  gap: var(--space-lg);
  min-width: 0;
  outline: none;
  padding: 0 var(--space-2xl) var(--space-2xl);
}
</style>
