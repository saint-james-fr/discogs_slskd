import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import { ICON_PATHS } from "./icons";
import UiIcon from "./UiIcon.vue";

it("draws every path of the icon, hidden from screen readers", () => {
  const { container } = render(UiIcon, { props: { name: "download" } });

  const svg = container.querySelector("svg");
  expect(svg?.getAttribute("aria-hidden")).toBe("true");
  expect(svg?.querySelectorAll("path")).toHaveLength(ICON_PATHS.download.length);
  expect(svg?.dataset.size).toBe("md");
});

it("is an image named by its label when it stands alone", () => {
  render(UiIcon, { props: { name: "alert", label: "Failed", size: "sm" } });

  const image = screen.getByRole("img", { name: "Failed" });
  expect(image.hasAttribute("aria-hidden")).toBe(false);
  expect(image.dataset.size).toBe("sm");
});
