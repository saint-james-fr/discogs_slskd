import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import UiButton from "./UiButton.vue";

it("is a button named by its text, with its variant and size", () => {
  render(UiButton, { props: { variant: "primary", size: "sm" }, slots: { default: "Hunt" } });

  const button = screen.getByRole("button", { name: "Hunt" });
  expect(button.getAttribute("type")).toBe("button");
  expect(button.dataset.variant).toBe("primary");
  expect(button.dataset.size).toBe("sm");
});

it("defaults to the standard variant and size, with no icon", () => {
  render(UiButton, { slots: { default: "Cancel" } });

  const button = screen.getByRole("button", { name: "Cancel" });
  expect(button.dataset.variant).toBe("default");
  expect(button.dataset.size).toBe("md");
  expect(button.querySelector("svg")).toBeNull();
});

it("leads with a hidden icon when given one", () => {
  render(UiButton, { props: { icon: "refresh" }, slots: { default: "Sync" } });

  const icon = screen.getByRole("button", { name: "Sync" }).querySelector("svg");
  expect(icon?.getAttribute("aria-hidden")).toBe("true");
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
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(false);
});

it("is disabled natively", async () => {
  const onClick = vi.fn();
  render(UiButton, { props: { disabled: true, onClick }, slots: { default: "Hunt" } });

  await userEvent.click(screen.getByRole("button", { name: "Hunt" }));

  expect(onClick).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Hunt" }).hasAttribute("disabled")).toBe(true);
});
