import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiSettingsRow from "./UiSettingsRow.vue";

it("shows the label, description, hint, and trailing control", () => {
  render(UiSettingsRow, {
    props: {
      label: "Quality floor",
      description: "Holds back sources below this format.",
      hint: "Manual Take anyway always overrides this.",
    },
    slots: {
      meta: "<span>Optional</span>",
      default: "<button type='button'>Change</button>",
    },
  });

  expect(screen.getByText("Quality floor")).toBeTruthy();
  expect(screen.getByText("Holds back sources below this format.")).toBeTruthy();
  expect(screen.getByText("Manual Take anyway always overrides this.")).toBeTruthy();
  expect(screen.getByText("Optional")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Change" })).toBeTruthy();
});

it("exposes the stacked layout attribute when requested", () => {
  const { container } = render(UiSettingsRow, {
    props: { label: "Library folder", layout: "stacked" },
    slots: { default: "<input aria-label='Library folder' />" },
  });

  expect(container.querySelector("[data-layout='stacked']")).toBeTruthy();
});
