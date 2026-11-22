import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiCount from "./UiCount.vue";

it("shows the number, neutral by default and read aloud", () => {
  render(UiCount, { props: { value: 12 } });

  const count = screen.getByText("12");
  expect(count.dataset.tone).toBe("neutral");
  expect(count.hasAttribute("aria-hidden")).toBe(false);
});

it("shows exact numbers, uncapped", () => {
  render(UiCount, { props: { value: 1234, tone: "accent" } });

  expect(screen.getByText("1234").dataset.tone).toBe("accent");
});

it("hides a decorative count from screen readers", () => {
  render(UiCount, { props: { value: 3, tone: "ok", decorative: true } });

  const count = screen.getByText("3");
  expect(count.getAttribute("aria-hidden")).toBe("true");
  expect(count.dataset.tone).toBe("ok");
});
