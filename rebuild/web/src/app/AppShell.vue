<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import { RouterLink, RouterView, useRouter } from "vue-router";

import UiNavItem from "@/shared/ui/UiNavItem.vue";

const router = useRouter();

const destinations = [{ name: "library", label: "Library", icon: "library", shortcut: "Meta+1" }] as const;

const onKeydown = (event: KeyboardEvent) => {
  if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  const destination = destinations[Number(event.key) - 1];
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
        v-slot="{ href, navigate, isActive }"
        :to="{ name: destination.name }"
        custom
      >
        <UiNavItem
          :label="destination.label"
          :icon="destination.icon"
          :href="href"
          :current="isActive"
          :shortcut="destination.shortcut"
          @click="navigate"
        />
      </RouterLink>
    </nav>
    <main class="content">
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
  padding: 0 var(--space-2xl) var(--space-2xl);
}
</style>
