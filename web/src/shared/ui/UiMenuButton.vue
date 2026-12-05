<script setup lang="ts">
/**
 * The `…` control and its action panel. Teleported and fixed-positioned because the rows that open it live inside a
 * horizontally scrolling table; an absolutely positioned panel would be clipped. Under `max-shell` the same panel is
 * a bottom sheet at the shell breakpoint, so the grammar does not change with the screen.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";

import type { IconName } from "./icons";
import type { MenuItem } from "./menu";
import UiIcon from "./UiIcon.vue";
import UiIconButton from "./UiIconButton.vue";

defineProps<{
  /** The accessible name of the trigger, e.g. "More actions for Track A". */
  label: string;
  items: readonly MenuItem[];
  icon?: IconName;
  variant?: "default" | "danger" | "plain";
}>();

const emit = defineEmits<{ select: [key: string]; open: [value: boolean] }>();

const open = ref(false);
const anchor = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const menuId = useId();
const narrow = ref(false);
const position = ref({ top: 0, left: 0 });
let previousOverflow: string | undefined;

const panelStyle = computed(() =>
  narrow.value ? {} : { top: `${String(position.value.top)}px`, left: `${String(position.value.left)}px` },
);

let media: MediaQueryList | undefined;

const measure = () => {
  const rect = anchor.value?.getBoundingClientRect();
  if (!rect) {
    return;
  }
  const margin = 8;
  const width = panel.value?.offsetWidth ?? 192;
  const height = panel.value?.offsetHeight ?? 0;
  let top = rect.bottom + 4;
  if (height > 0 && top + height > window.innerHeight - margin) {
    top = Math.max(margin, rect.top - height - 4);
  }
  const left = Math.min(Math.max(margin, rect.right - width), window.innerWidth - width - margin);
  position.value = { top, left };
};

const focusFirst = () => {
  panel.value?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
};

const setOpen = async (next: boolean) => {
  if (next === open.value) {
    return;
  }
  open.value = next;
  emit("open", next);
  if (next) {
    await nextTick();
    measure();
    // The panel's own size feeds the flip/clamp, so measure again once it has rendered at that width.
    await nextTick();
    measure();
    focusFirst();
  } else {
    anchor.value?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }
};

const choose = (item: MenuItem) => {
  if (item.disabled) {
    return;
  }
  emit("select", item.key);
  void setOpen(false);
};

const onKeydown = (event: KeyboardEvent) => {
  if (!open.value) {
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    void setOpen(false);
    return;
  }
  if (event.key === "Tab") {
    // Leaving the menu (or the sheet) closes it; focus then moves past the trigger naturally.
    void setOpen(false);
    return;
  }
  const buttons = [...(panel.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
  if (buttons.length === 0) {
    return;
  }
  if (event.key === "Home" || event.key === "End") {
    event.preventDefault();
    buttons[event.key === "Home" ? 0 : buttons.length - 1]?.focus();
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
    return;
  }
  event.preventDefault();
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  const next = (current + step + buttons.length) % buttons.length;
  buttons[next]?.focus();
};

const onScroll = (event: Event) => {
  if (panel.value !== null && event.target instanceof Node && panel.value.contains(event.target)) {
    return;
  }
  void setOpen(false);
};

/** The page's scroll containers are many; listen in capture so any of them closes the panel. */
const trackScroll = (on: boolean) => {
  if (on) {
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", measure);
    window.addEventListener("keydown", onKeydown);
  } else {
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", measure);
    window.removeEventListener("keydown", onKeydown);
  }
};

const lockBody = (on: boolean) => {
  if (on) {
    previousOverflow ??= document.body.style.overflow;
    document.body.style.overflow = "hidden";
  } else if (previousOverflow !== undefined) {
    document.body.style.overflow = previousOverflow;
    previousOverflow = undefined;
  }
};

watch([open, narrow], ([isOpen, isNarrow]) => {
  trackScroll(isOpen);
  lockBody(isOpen && isNarrow);
});

const onMedia = (event: MediaQueryListEvent) => {
  narrow.value = event.matches;
};

onMounted(() => {
  if (typeof window.matchMedia === "function") {
    media = window.matchMedia("(width < 56.25rem)");
    narrow.value = media.matches;
    media.addEventListener("change", onMedia);
  }
});

onBeforeUnmount(() => {
  trackScroll(false);
  lockBody(false);
  media?.removeEventListener("change", onMedia);
});
</script>

<template>
  <span ref="anchor" class="anchor">
    <UiIconButton
      :icon="icon ?? 'menu'"
      :label="label"
      :variant="variant ?? 'plain'"
      :aria-expanded="open"
      aria-haspopup="menu"
      :aria-controls="open ? menuId : undefined"
      @click.stop="void setOpen(!open)"
    />
  </span>
  <Teleport to="body">
    <template v-if="open">
      <div class="scrim" aria-hidden="true" @click.stop="void setOpen(false)" />
      <div
        :id="menuId"
        ref="panel"
        class="menu"
        :class="{ sheet: narrow }"
        role="menu"
        :aria-label="label"
        :style="panelStyle"
        @pointerdown.stop
      >
        <template v-for="(item, index) in items" :key="item.key">
          <hr v-if="item.danger && index > 0 && !items[index - 1]?.danger" class="separator" />
          <button
            type="button"
            role="menuitem"
            class="item"
            :class="{ danger: item.danger }"
            :disabled="item.disabled"
            :title="item.hint"
            :aria-label="item.hint ? `${item.label} — ${item.hint}` : undefined"
            @click="choose(item)"
          >
            <UiIcon :name="item.icon" size="sm" class="item-icon" aria-hidden="true" />
            <span class="item-label">{{ item.label }}</span>
          </button>
        </template>
      </div>
    </template>
  </Teleport>
</template>

<style scoped>
.anchor {
  display: inline-flex;
}

.scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
}

.menu {
  position: fixed;
  z-index: calc(var(--z-overlay) + 1);
  display: grid;
  gap: var(--space-2xs);
  inline-size: max-content;
  min-inline-size: 11rem;
  max-inline-size: min(18rem, calc(100vw - 1rem));
  max-block-size: min(24rem, calc(100vh - 1rem));
  overflow-y: auto;
  margin: 0;
  padding: var(--space-xs);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-overlay);
}

.separator {
  margin: var(--space-2xs) 0;
  border: 0;
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  inline-size: 100%;
  min-block-size: var(--size-control-sm);
  margin: 0;
  padding: var(--space-xs) var(--space-sm);
  border: 0;
  border-radius: var(--radius-sm);
  background-color: transparent;
  color: var(--color-fg);
  font: inherit;
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
  text-align: start;
  cursor: pointer;
}

.item:disabled {
  color: var(--color-fg-3);
  cursor: default;
}

.item:focus-visible {
  outline: none;
  box-shadow: var(--shadow-focus);
}

.item.danger {
  color: var(--color-bad);
}

.item:hover:enabled {
  background-color: var(--color-hover);
}

.item.danger:hover:enabled {
  background-color: var(--color-bad-soft);
}

.item-icon {
  flex: none;
  color: var(--color-fg-2);
}

.item.danger .item-icon {
  color: var(--color-bad);
}

.item-label {
  min-inline-size: 0;
}

/* A phone gets a sheet, not a popover the thumb has to chase. The inline position is cleared by `panelStyle`. */
@media (width < 56.25rem) {
  .menu {
    inset-inline: 0;
    inset-block-end: 0;
    inline-size: auto;
    min-inline-size: 0;
    max-inline-size: none;
    max-block-size: min(70vh, 34rem);
    padding: var(--space-sm) var(--space-md) calc(var(--space-md) + env(safe-area-inset-bottom, 0px));
    border-radius: var(--radius-md) var(--radius-md) 0 0;
    box-shadow: var(--shadow-overlay);
    animation: sheet-in var(--duration-fast) var(--ease-out);
  }

  .item {
    min-block-size: 44px;
  }

  .scrim {
    background-color: var(--color-scrim);
  }

  /* Touch has no hover: the trigger is a finger target even before the mobile shell owns row sizing. */
  .anchor :deep(.icon-button) {
    inline-size: 44px;
    block-size: 44px;
  }

  @keyframes sheet-in {
    from {
      translate: 0 24px;
      opacity: 0;
    }

    to {
      translate: 0 0;
      opacity: 1;
    }
  }
}

@media (prefers-reduced-motion: reduce) {
  .menu {
    animation: none;
  }
}
</style>
