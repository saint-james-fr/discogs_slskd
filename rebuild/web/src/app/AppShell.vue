<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";

import UiNavItem from "@/shared/ui/UiNavItem.vue";

const route = useRoute();
const router = useRouter();

/** `routes`: every page that belongs to the destination, so the rail stays marked on its detail pages. */
const destinations = [
  { name: "library", label: "Library", icon: "library", shortcut: "Meta+1", routes: ["library", "release"] },
] as const;

const isCurrent = (destination: (typeof destinations)[number]) =>
  destination.routes.some((name) => name === route.name);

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

.rail {
  display: grid;
  align-content: start;
  gap: var(--space-2xs);
  padding: var(--size-drag-zone) var(--space-md) var(--space-md);
  border-inline-end: var(--border-hairline) solid var(--color-line);
  background-color: var(--color-chrome);
}

.content {
  min-width: 0;
  outline: none;
  padding: 0 var(--space-2xl) var(--space-2xl);
}
</style>
