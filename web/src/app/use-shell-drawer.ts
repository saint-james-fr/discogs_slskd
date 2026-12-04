import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

/**
 * The narrow shell's navigation drawer: one state for the header toggle, the drawer, the scrim and the page's scroll
 * lock (`body:has(.shell[data-nav-open])`). Opening focuses the first control in the rail; closing gives focus back to
 * whatever opened it. While open, Escape closes and Tab wraps inside the rail, so the page behind the scrim stays out
 * of the keyboard's reach.
 *
 * The drawer only exists below `--breakpoint-shell`. Growing the window past it closes the drawer without focus
 * (the opener is hidden at desktop width), which also releases the page scroll lock.
 */
export const useShellDrawer = () => {
  const open = ref(false);
  const rail = ref<HTMLElement | null>(null);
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
  const narrow = () => {
    if (typeof window.matchMedia !== "function") {
      return true;
    }
    const value = getComputedStyle(document.documentElement).getPropertyValue("--breakpoint-shell").trim();
    return window.matchMedia(`(width < ${value || "56.25rem"})`).matches;
  };

  const onResize = () => {
    if (!narrow()) {
      closeWithoutFocus();
    }
  };

  onMounted(() => {
    window.addEventListener("resize", onResize);
  });
  onBeforeUnmount(() => {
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

  return { open, rail, openDrawer, close, closeWithoutFocus, onKeydown };
};
