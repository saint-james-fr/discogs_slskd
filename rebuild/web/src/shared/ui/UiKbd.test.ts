import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import { shortcutGlyphs } from "./shortcut";
import UiKbd from "./UiKbd.vue";

it("shows a shortcut in a kbd element", () => {
  render(UiKbd, { props: { keys: "⌘K" } });

  expect(screen.getByText("⌘K").tagName).toBe("KBD");
});

it.each([
  ["Meta+1", "⌘1"],
  ["Meta+Shift+f", "⇧⌘F"],
  ["Shift+Meta+F", "⇧⌘F"],
  ["Control+Alt+Shift+Meta+K", "⌃⌥⇧⌘K"],
  ["Escape", "ESCAPE"],
])("shows %s as %s", (shortcut, glyphs) => {
  expect(shortcutGlyphs(shortcut)).toBe(glyphs);
});
