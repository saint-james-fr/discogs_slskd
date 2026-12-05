import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiProgress from "./UiProgress.vue";

it("fills by value when the total is known", () => {
  render(UiProgress, {
    props: { variant: "bar", label: "A2 from vinyl-keeper", value: 12, max: 31 },
  });

  const bar = screen.getByRole("progressbar", { name: "A2 from vinyl-keeper" });
  expect(bar.getAttribute("aria-valuenow")).toBe("12");
  expect(bar.getAttribute("aria-valuemax")).toBe("31");
  expect(bar.querySelector<HTMLElement>(".flame")?.style.width).toBe("39%");
});

it("is the rail alone in the row shape, still announced", () => {
  render(UiProgress, { props: { variant: "bar", label: "A2 from vinyl-keeper" } });

  const bar = screen.getByRole("progressbar", { name: "A2 from vinyl-keeper" });
  expect(bar.getAttribute("data-variant")).toBe("bar");
  expect(bar.getAttribute("aria-valuenow")).toBeNull();
  expect(bar.querySelector(".label")).toBeNull();
  expect(bar.querySelector(".rail")).toBeTruthy();
});
