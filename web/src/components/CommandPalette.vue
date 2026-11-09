<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";

import type { IconName } from "../icons.ts";
import AppIcon from "./AppIcon.vue";

export type CommandItem = {
  id: string;
  label: string;
  detail?: string;
  shortcut?: string;
  icon?: IconName;
  keywords?: string;
  run: () => void;
};

const open = defineModel<boolean>("open", { required: true });

const props = defineProps<{
  commands: CommandItem[];
}>();

const query = ref("");
const activeIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);

const close = (): void => {
  open.value = false;
};

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (q === "") return props.commands;
  return props.commands.filter((item) => {
    const haystack = `${item.label} ${item.detail ?? ""} ${item.keywords ?? ""}`.toLowerCase();
    return haystack.includes(q);
  });
});

watch(
  open,
  async (isOpen) => {
    if (!isOpen) {
      query.value = "";
      activeIndex.value = 0;
      return;
    }
    await nextTick();
    inputRef.value?.focus();
    activeIndex.value = 0;
  },
);

watch(filtered, () => {
  activeIndex.value = 0;
});

const runActive = (): void => {
  const item = filtered.value[activeIndex.value];
  if (item === undefined) return;
  close();
  item.run();
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === "Escape") {
    event.preventDefault();
    close();
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    activeIndex.value = Math.min(activeIndex.value + 1, Math.max(0, filtered.value.length - 1));
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    activeIndex.value = Math.max(activeIndex.value - 1, 0);
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    runActive();
  }
};

useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (!open.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    close();
  }
});
</script>

<template>
  <Teleport to="body">
    <!-- Same overlay as the resolution modal: always painted, however the palette got focus. -->
    <div v-if="open" class="command-backdrop" role="presentation" @click.self="close">
      <div class="command-palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <label class="command-search">
          <AppIcon name="search" />
          <input
            ref="inputRef"
            v-model="query"
            type="search"
            placeholder="Jump to a page or run an action…"
            autocomplete="off"
            spellcheck="false"
            @keydown="onKeydown"
          />
          <span class="kbd">Esc</span>
        </label>
        <ul v-if="filtered.length > 0" class="command-list" role="listbox">
          <li v-for="(item, index) in filtered" :key="item.id" role="option" :aria-selected="index === activeIndex">
            <button
              type="button"
              :class="{ active: index === activeIndex }"
              @click="
                () => {
                  close();
                  item.run();
                }
              "
            >
              <AppIcon v-if="item.icon" :name="item.icon" />
              <span class="command-label">{{ item.label }}</span>
              <span v-if="item.detail" class="command-detail">{{ item.detail }}</span>
              <span v-if="item.shortcut" class="rail-kbd">{{ item.shortcut }}</span>
            </button>
          </li>
        </ul>
        <p v-else class="command-empty muted">No matching commands.</p>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.command-backdrop {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 18vh 16px 24px;
  background: color-mix(in srgb, var(--bg) 52%, transparent);
  backdrop-filter: saturate(150%) blur(20px);
  -webkit-backdrop-filter: saturate(150%) blur(20px);
}

/* Opened via ⌘K — no enter/exit motion (high-frequency keyboard action). */
.command-palette {
  position: relative;
  z-index: 71;
  width: min(520px, 100%);
  max-height: 100%;
  overflow: auto;
  padding: 8px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-lg);
  background: var(--vibrancy-bar);
  backdrop-filter: saturate(180%) blur(24px);
  -webkit-backdrop-filter: saturate(180%) blur(24px);
  box-shadow: var(--shadow-lg);
}

.command-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border-bottom: 0.5px solid var(--hairline);
  color: var(--fg-2);
}

.command-search input {
  flex: 1;
  min-width: 0;
  border: none;
  background: none;
  color: var(--fg);
  font-family: inherit;
  font-size: inherit;
  line-height: inherit;
  outline: none;
  -webkit-appearance: none;
  appearance: none;
}

.command-list {
  list-style: none;
  margin: 0;
  padding: 4px 0 0;
  max-height: min(50vh, 360px);
  overflow: auto;
}

.command-list button {
  display: grid;
  grid-template-columns: 16px 1fr auto auto;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 8px;
  border: none;
  border-radius: var(--r-sm);
  background: none;
  color: var(--fg-2);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.command-list button.active {
  background: var(--surface-hover);
  color: var(--fg);
}

@media (hover: hover) and (pointer: fine) {
  .command-list button:hover {
    background: var(--surface-hover);
    color: var(--fg);
  }
}

.command-detail {
  color: var(--fg-2);
  font-size: 12px;
  justify-self: end;
}

.command-empty {
  margin: 8px 4px 4px;
  font-size: 13px;
}

@media (max-width: 520px) {
  .command-backdrop {
    align-items: flex-end;
    padding: 8px 8px calc(10px + env(safe-area-inset-bottom, 0px));
  }

  .command-palette {
    width: 100%;
    max-height: min(72vh, 520px);
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
  }

  .command-list button {
    grid-template-columns: 16px minmax(0, 1fr);
    row-gap: 2px;
    min-height: 44px;
    padding: 10px 8px;
  }

  .command-detail,
  .command-list button .rail-kbd {
    grid-column: 2;
    justify-self: start;
    font-size: 11px;
  }
}
</style>
