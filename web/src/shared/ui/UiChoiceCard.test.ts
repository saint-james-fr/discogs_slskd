import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import UiChoiceCard from "./UiChoiceCard.vue";

it("presses as selected and emits select", async () => {
  const onSelect = vi.fn();
  render(UiChoiceCard, {
    props: {
      title: "Collection",
      meta: "Your owned releases",
      selected: true,
      onSelect,
    },
  });
  const button = screen.getByRole("button", { name: /Collection/ });
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(button.getAttribute("data-selected")).toBe("true");
  await userEvent.click(button);
  expect(onSelect).toHaveBeenCalledTimes(1);
});
