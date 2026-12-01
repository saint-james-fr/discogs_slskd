import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiPill from "./UiPill.vue";

it("shows its label with its tone and icon", () => {
  render(UiPill, { props: { tone: "ok", icon: "check" }, slots: { default: "In library" } });

  const pill = screen.getByText("In library");
  expect(pill.dataset.tone).toBe("ok");
  expect(pill.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
});

it("is neutral by default", () => {
  render(UiPill, { slots: { default: "Not hunted" } });

  const pill = screen.getByText("Not hunted");
  expect(pill.dataset.tone).toBe("neutral");
  expect(pill.querySelector("svg")).toBeNull();
});
