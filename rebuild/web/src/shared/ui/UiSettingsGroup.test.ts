import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiSettingsGroup from "./UiSettingsGroup.vue";

it("renders a titled settings group with description, rows, and footer", () => {
  render(UiSettingsGroup, {
    props: {
      title: "Automatic stages",
      titleId: "stages-group",
      description: "Choose what runs in the background.",
    },
    slots: {
      default: "<div>Row one</div>",
      footer: "<p>Applies immediately.</p>",
    },
  });

  const heading = screen.getByRole("heading", { level: 3, name: "Automatic stages" });
  expect(heading.id).toBe("stages-group");
  expect(screen.getByText("Choose what runs in the background.")).toBeTruthy();
  expect(screen.getByText("Row one")).toBeTruthy();
  expect(screen.getByText("Applies immediately.")).toBeTruthy();
});

it("renders cleanly without a header or footer", () => {
  render(UiSettingsGroup, {
    slots: { default: "<div>Only content</div>" },
  });

  expect(screen.queryByRole("heading")).toBeNull();
  expect(screen.getByText("Only content")).toBeTruthy();
});
