<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";

import type { SeverityDto } from "@/shared/ipc";
import type { IconName } from "@/shared/ui/icons";
import CommandPalette from "@/features/palette/CommandPalette.vue";
import UiNavItem from "@/shared/ui/UiNavItem.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";

import { engineStatusQuery, needsYouQuery } from "./queries";

const route = useRoute();
const router = useRouter();

type Destination = {
  name: string;
  label: string;
  icon: IconName;
  /** In `aria-keyshortcuts` notation; `null` for a page with no shortcut, as Help has none in the app this replaces. */
  shortcut: string | null;
  /** Every page that belongs to the destination, so the rail stays marked on its detail pages. */
  routes: readonly string[];
};

/** `routes`: every page that belongs to the destination, so the rail stays marked on its detail pages. */
const destinations: readonly Destination[] = [
  { name: "library", label: "Library", icon: "library", shortcut: "Meta+1", routes: ["library", "release"] },
  {
    name: "needs-you",
    label: "Needs you",
    icon: "alert",
    shortcut: "Meta+2",
    routes: ["needs-you"],
  },
  {
    name: "manual-search",
    label: "Search",
    icon: "search",
    shortcut: "Meta+5",
    routes: ["manual-search"],
  },
  {
    name: "auto",
    label: "Auto",
    icon: "clock",
    shortcut: "Meta+3",
    routes: ["auto"],
  },
  { name: "transfers", label: "Transfers", icon: "download", shortcut: "Meta+4", routes: ["transfers"] },
  { name: "statistics", label: "Statistics", icon: "activity", shortcut: "Meta+6", routes: ["statistics"] },
  { name: "diagnostics", label: "Diagnostics", icon: "sliders", shortcut: "Meta+7", routes: ["diagnostics"] },
  // Before Settings, as in the app this replaces: someone looking for help reads down and finds it there.
  { name: "help", label: "Help", icon: "help", shortcut: null, routes: ["help"] },
  { name: "settings", label: "Settings", icon: "sliders", shortcut: "Meta+8", routes: ["settings"] },
];

const isCurrent = (destination: (typeof destinations)[number]) =>
  destination.routes.some((name) => name === route.name);

const engine = useQuery(engineStatusQuery);

/**
 * The rail's counts. Needs you is the only one: its badge is decisions waiting, so it is worth seeing from every
 * page. It is read from the same query the page lists, so the two can never disagree. A zero badge is left off
 * the item entirely rather than shown as "0".
 */
const needsYou = useQuery(needsYouQuery);

const countProps = (destination: string) => {
  if (destination !== "needs-you") {
    return {};
  }
  const count = needsYou.data.value?.badge ?? 0;
  return count > 0 ? { count, countTone: "accent" as const } : {};
};

const severity = {
  ok: { label: "Soulseek ready", tone: "ok" },
  pending: { label: "Soulseek connecting", tone: "info" },
  fail: { label: "Soulseek needs you", tone: "bad" },
} as const satisfies Record<SeverityDto, { label: string; tone: PillTone }>;

/** Searches wait while the engine is not ready; the rail always says why. */
const engineLine = computed(() => {
  if (engine.isError.value) {
    return { ...severity.fail, detail: "The app could not read the Soulseek status." };
  }
  const status = engine.data.value;
  return (
    status && { ...severity[status.severity], detail: status.severity === "ok" ? undefined : status.detail }
  );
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
  // `code`, not `key`: ⌘1 is the same physical key on every layout, including AZERTY where `key` is "&". Matched
  // against each destination's own shortcut, so a page without one (Help) costs nothing and the order is free.
  const digit = event.code.replace("Digit", "");
  const destination = destinations.find((entry) => entry.shortcut === `Meta+${digit}`);
  if (destination) {
    event.preventDefault();
    void router.push({ name: destination.name });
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
      <RouterLink
        v-for="destination in destinations"
        :key="destination.name"
        v-slot="{ href, navigate }"
        :to="{ name: destination.name }"
        custom
      >
        <UiNavItem
          :label="destination.label"
          :icon="destination.icon"
          :href="href"
          :current="isCurrent(destination)"
          :shortcut="destination.shortcut"
          v-bind="countProps(destination.name)"
          @click="navigate"
        />
      </RouterLink>
      <div v-if="engineLine" class="engine" role="status" aria-label="Soulseek status">
        <UiPill :tone="engineLine.tone">{{ engineLine.label }}</UiPill>
        <p v-if="engineLine.detail">{{ engineLine.detail }}</p>
      </div>
    </nav>
    <main class="content" tabindex="-1">
      <RouterView />
    </main>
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
  gap: var(--space-2xs);
  padding: var(--size-drag-zone) var(--space-md) var(--space-md);
  border-inline-end: var(--border-hairline) solid var(--color-line);
  background-color: var(--color-chrome);
}

.engine {
  display: grid;
  justify-items: start;
  gap: var(--space-xs);
  margin-block-start: auto;
}

.content {
  min-width: 0;
  outline: none;
  padding: 0 var(--space-2xl) var(--space-2xl);
}
</style>
