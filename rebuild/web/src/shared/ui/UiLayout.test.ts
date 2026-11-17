import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiEmptyState from "./UiEmptyState.vue";
import UiNavItem from "./UiNavItem.vue";
import UiPageHeader from "./UiPageHeader.vue";
import UiSkeleton from "./UiSkeleton.vue";
import UiToolbar from "./UiToolbar.vue";

it("titles the page and is the window's drag zone", () => {
  render(UiPageHeader, {
    props: { title: "Library" },
    slots: { status: "<span>Syncing…</span>", actions: "<button>Sync</button>" },
  });

  expect(screen.getByRole("heading", { level: 1, name: "Library" })).toBeTruthy();
  expect(screen.getByRole("banner").hasAttribute("data-tauri-drag-region")).toBe(true);
  expect(screen.getByText("Syncing…")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sync" })).toBeTruthy();
});

it("groups toolbar controls under a name", () => {
  render(UiToolbar, {
    props: { label: "Library filters" },
    slots: { default: "<button>All</button>", end: "<button>Sort</button>" },
  });

  const toolbar = screen.getByRole("group", { name: "Library filters" });
  expect(toolbar.textContent).toBe("AllSort");
});

it("explains an empty page and offers one action", () => {
  render(UiEmptyState, {
    props: { title: "No releases yet", body: "Connect Discogs to import your collection.", icon: "album" },
    slots: { default: "<button>Connect Discogs</button>" },
  });

  expect(screen.getByRole("heading", { name: "No releases yet" })).toBeTruthy();
  expect(screen.getByText("Connect Discogs to import your collection.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connect Discogs" })).toBeTruthy();
});

it("draws hidden placeholder lines", () => {
  const { container } = render(UiSkeleton, { props: { lines: 4, shape: "row" } });

  const skeleton = container.firstElementChild as HTMLElement;
  expect(skeleton.getAttribute("aria-hidden")).toBe("true");
  expect(skeleton.dataset.shape).toBe("row");
  expect(skeleton.children).toHaveLength(4);
});

it("links a rail destination, marks the current page and announces its shortcut", () => {
  render(UiNavItem, {
    props: {
      label: "Library",
      icon: "library",
      href: "/library",
      current: true,
      count: 12,
      shortcut: "Meta+1",
      shortcutLabel: "⌘1",
    },
  });

  const link = screen.getByRole("link", { name: /Library/ });
  expect(link.getAttribute("href")).toBe("/library");
  expect(link.getAttribute("aria-current")).toBe("page");
  expect(link.getAttribute("aria-keyshortcuts")).toBe("Meta+1");
  expect(screen.getByText("12").dataset.tone).toBe("accent");
  expect(screen.getByText("⌘1").getAttribute("aria-hidden")).toBe("true");
});

it("leaves other destinations unmarked", () => {
  render(UiNavItem, { props: { label: "Hunt", icon: "download", href: "/hunt" } });

  expect(screen.getByRole("link", { name: "Hunt" }).hasAttribute("aria-current")).toBe(false);
});
