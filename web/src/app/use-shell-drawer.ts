import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

/**
 * The narrow shell's navigation drawer: one state for the header toggle, the drawer, the scrim and the page's scroll
 * lock (`body:has(.shell[data-nav-open])`). Opening focuses the first control in the rail; closing gives focus back to
 * whatever opened it. While open, Escape closes and Tab wraps inside the rail, so the page behind the scrim stays out
 * of the keyboard's reach.
 *
 * `narrow` is the same `--breakpoint-shell` test the layout uses, so the shell can decide what the drawer contains
 * (the narrow accordion) from the same fact the CSS renders it with.
 *
 * The drawer only exists below `--breakpoint-shell`. Growing the window past it closes the drawer without focus
 * (the opener is hidden at desktop width), which also releases the page scroll lock.
 */
export const useShellDrawer = () => {
  const open = ref(false);
  const rail = ref<HTMLElement | null>(null);
  const narrow = ref(false);
  let media: MediaQueryList | undefined;
  let opener: HTMLElement | null = null;

  const focusables = () =>
    Array.from(
      rail.value?.querySelectorAll<HTMLElement>(
        "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])",
      ) ?? [],
    ).filter((element) => element.offsetParent !== null);

  const openDrawer = async () => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open.value = true;
    await nextTick();
    focusables()[0]?.focus();
  };

  const close = () => {
    if (!open.value) {
      return;
    }
    open.value = false;
    opener?.focus();
    opener = null;
  };

  /** For a route change or a viewport that no longer has a drawer: close without pulling focus into a hidden control. */
  const closeWithoutFocus = () => {
    open.value = false;
    opener = null;
  };

  /** Below the shell breakpoint; the value comes from the token so JS and CSS cannot disagree. */
  const query = () => {
    if (typeof window.matchMedia !== "function") {
      return null;
    }
    const value = getComputedStyle(document.documentElement).getPropertyValue("--breakpoint-shell").trim();
    return window.matchMedia(`(width < ${value || "56.25rem"})`);
  };

  const onMedia = (event: MediaQueryListEvent) => {
    narrow.value = event.matches;
    if (!narrow.value) {
      closeWithoutFocus();
    }
  };

  const onResize = () => {
    const match = query();
    if (match) {
      narrow.value = match.matches;
    }
    // A resize is the fallback for a webview without `change` events on its media query.
    if (!narrow.value) {
      closeWithoutFocus();
    }
  };

  onMounted(() => {
    media = query() ?? undefined;
    if (media) {
      narrow.value = media.matches;
      media.addEventListener("change", onMedia);
    }
    window.addEventListener("resize", onResize);
  });
  onBeforeUnmount(() => {
    media?.removeEventListener("change", onMedia);
    window.removeEventListener("resize", onResize);
  });

  /** Handles the keys that belong to an open drawer; returns whether it took the event. */
  const onKeydown = (event: KeyboardEvent): boolean => {
    if (!open.value) {
      return false;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return true;
    }
    if (event.key !== "Tab") {
      return false;
    }
    const items = focusables();
    const first = items[0];
    const last = items[items.length - 1];
    if (first !== undefined && last !== undefined) {
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    return true;
  };

  return { open, rail, narrow, openDrawer, close, closeWithoutFocus, onKeydown };
};
