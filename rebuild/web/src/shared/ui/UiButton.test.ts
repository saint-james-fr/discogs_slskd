import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import UiButton from "./UiButton.vue";
import UiIconButton from "./UiIconButton.vue";

it("is a button named by its text, with its variant and size", () => {
  render(UiButton, { props: { variant: "primary", size: "sm" }, slots: { default: "Hunt" } });

  const button = screen.getByRole("button", { name: "Hunt" });
  expect(button.getAttribute("type")).toBe("button");
  expect(button.dataset.variant).toBe("primary");
  expect(button.dataset.size).toBe("sm");
});

it("defaults to the standard variant and size", () => {
  render(UiButton, { slots: { default: "Cancel" } });

  const button = screen.getByRole("button", { name: "Cancel" });
  expect(button.dataset.variant).toBe("default");
  expect(button.dataset.size).toBe("md");
});

it("reports clicks", async () => {
  const onClick = vi.fn();
  render(UiButton, { props: { onClick }, slots: { default: "Hunt" } });

  await userEvent.click(screen.getByRole("button", { name: "Hunt" }));

  expect(onClick).toHaveBeenCalledOnce();
});

it("ignores clicks while busy but stays focusable", async () => {
  const onClick = vi.fn();
  render(UiButton, { props: { busy: true, onClick }, slots: { default: "Hunt" } });
  const button = screen.getByRole("button", { name: "Hunt" });

  await userEvent.click(button);

  expect(onClick).not.toHaveBeenCalled();
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(false);
});

it("is disabled natively", async () => {
  const onClick = vi.fn();
  render(UiButton, { props: { disabled: true, onClick }, slots: { default: "Hunt" } });

  await userEvent.click(screen.getByRole("button", { name: "Hunt" }));

  expect(onClick).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Hunt" }).hasAttribute("disabled")).toBe(true);
});

it("names an icon button by its label and hides the icon", async () => {
  const onClick = vi.fn();
  const { container } = render(UiIconButton, { props: { icon: "x", label: "Close", onClick } });

  await userEvent.click(screen.getByRole("button", { name: "Close" }));

  expect(onClick).toHaveBeenCalledOnce();
  expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
});
