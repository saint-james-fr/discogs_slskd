import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiCount from "./UiCount.vue";
import UiKbd from "./UiKbd.vue";
import UiPill from "./UiPill.vue";

it("shows its label with its tone", () => {
  render(UiPill, { props: { tone: "ok", icon: "check" }, slots: { default: "In library" } });

  expect(screen.getByText("In library").dataset.tone).toBe("ok");
});

it("is neutral by default", () => {
  render(UiPill, { slots: { default: "Not hunted" } });

  expect(screen.getByText("Not hunted").dataset.tone).toBe("neutral");
});

it("caps a count at 999+", () => {
  render(UiCount, { props: { value: 1234, tone: "accent" } });

  const count = screen.getByText("999+");
  expect(count.dataset.tone).toBe("accent");
  expect(count.hasAttribute("aria-hidden")).toBe(false);
});

it("hides a decorative count from screen readers", () => {
  render(UiCount, { props: { value: 3, decorative: true } });

  expect(screen.getByText("3").getAttribute("aria-hidden")).toBe("true");
});

it("shows a shortcut in a kbd element", () => {
  render(UiKbd, { props: { keys: "⌘K" } });

  expect(screen.getByText("⌘K").tagName).toBe("KBD");
});
