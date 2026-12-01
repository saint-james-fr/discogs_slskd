import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import UiIconButton from "./UiIconButton.vue";

it("is named by its label, with a hidden icon", async () => {
  const onClick = vi.fn();
  render(UiIconButton, { props: { icon: "x", label: "Close", onClick } });

  const button = screen.getByRole("button", { name: "Close" });
  await userEvent.click(button);

  expect(onClick).toHaveBeenCalledOnce();
  expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(button.dataset.variant).toBe("plain");
  expect(button.dataset.size).toBe("md");
});

it("takes a variant and a size", () => {
  render(UiIconButton, { props: { icon: "x", label: "Remove", variant: "danger", size: "sm" } });

  const button = screen.getByRole("button", { name: "Remove" });
  expect(button.dataset.variant).toBe("danger");
  expect(button.dataset.size).toBe("sm");
});

it("is disabled natively", async () => {
  const onClick = vi.fn();
  render(UiIconButton, { props: { icon: "x", label: "Close", disabled: true, onClick } });

  await userEvent.click(screen.getByRole("button", { name: "Close" }));

  expect(onClick).not.toHaveBeenCalled();
});
