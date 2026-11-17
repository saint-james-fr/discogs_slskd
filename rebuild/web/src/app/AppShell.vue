<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, onMounted } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";

import type { SeverityDto } from "@/shared/ipc";
import UiNavItem from "@/shared/ui/UiNavItem.vue";
import UiPill, { type PillTone } from "@/shared/ui/UiPill.vue";

import { engineStatusQuery } from "./queries";

const route = useRoute();
const router = useRouter();

/** `routes`: every page that belongs to the destination, so the rail stays marked on its detail pages. */
const destinations = [
  { name: "library", label: "Library", icon: "library", shortcut: "Meta+1", routes: ["library", "release"] },
  { name: "transfers", label: "Transfers", icon: "download", shortcut: "Meta+2", routes: ["transfers"] },
] as const;

const isCurrent = (destination: (typeof destinations)[number]) =>
  destination.routes.some((name) => name === route.name);

const engine = useQuery(engineStatusQuery);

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

const onKeydown = (event: KeyboardEvent) => {
  if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.repeat) {
    return;
  }
  // `code`, not `key`: ⌘1 is the same physical key on every layout, including AZERTY where `key` is "&".
  const destination = destinations[Number(event.code.replace("Digit", "")) - 1];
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
