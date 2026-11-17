import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiNavItem from "./UiNavItem.vue";

it("links a destination, marks the current page and announces its shortcut", () => {
  render(UiNavItem, {
    props: {
      label: "Library",
      icon: "library",
      href: "/library",
      current: true,
      count: 12,
      shortcut: "Meta+1",
    },
  });

  const link = screen.getByRole("link", { name: /Library/ });
  expect(link.getAttribute("href")).toBe("/library");
  expect(link.getAttribute("aria-current")).toBe("page");
  expect(link.getAttribute("aria-keyshortcuts")).toBe("Meta+1");
  expect(screen.getByText("12").dataset.tone).toBe("accent");
  expect(screen.getByText("⌘1").getAttribute("aria-hidden")).toBe("true");
});

it("leaves other destinations unmarked, with a neutral count and no shortcut", () => {
  render(UiNavItem, { props: { label: "Hunt", icon: "download", href: "/hunt", count: 2 } });

  const link = screen.getByRole("link", { name: /Hunt/ });
  expect(link.hasAttribute("aria-current")).toBe(false);
  expect(link.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(link.querySelector("kbd")).toBeNull();
  expect(screen.getByText("2").dataset.tone).toBe("neutral");
});

it("takes an explicit count tone", () => {
  render(UiNavItem, { props: { label: "Auto", icon: "flame", href: "/auto", count: 1, countTone: "ok" } });

  expect(screen.getByText("1").dataset.tone).toBe("ok");
});
