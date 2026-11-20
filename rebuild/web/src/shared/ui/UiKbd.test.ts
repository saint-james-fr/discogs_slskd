import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiKbd from "./UiKbd.vue";

it("shows a shortcut in a kbd element", () => {
  render(UiKbd, { props: { keys: "⌘K" } });

  expect(screen.getByText("⌘K").tagName).toBe("KBD");
});
