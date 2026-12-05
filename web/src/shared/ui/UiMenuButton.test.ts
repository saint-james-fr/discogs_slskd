import { render, screen, waitFor } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import type { MenuItem } from "./menu";
import UiMenuButton from "./UiMenuButton.vue";

const items: MenuItem[] = [
  { key: "manual", label: "Manual search", icon: "search" },
  { key: "delete", label: "Delete from library", icon: "trash", danger: true },
  { key: "blocked", label: "Blocked", icon: "x", disabled: true },
];

const renderMenu = (onSelect = vi.fn()) =>
  render(UiMenuButton, {
    props: { label: "More actions for Paper Girl", items },
    attrs: { onSelect },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

it("opens a labelled menu from its icon button", async () => {
  const onSelect = vi.fn();
  renderMenu(onSelect);

  const trigger = screen.getByRole("button", { name: "More actions for Paper Girl" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await userEvent.click(trigger);

  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("menu", { name: "More actions for Paper Girl" })).toBeTruthy();
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Manual search",
    "Delete from library",
    "Blocked",
  ]);

  await userEvent.click(screen.getByRole("menuitem", { name: "Manual search" }));
  expect(onSelect).toHaveBeenCalledWith("manual");
  expect(screen.queryByRole("menu")).toBeNull();
});

it("focuses the first item and closes on an outside click", async () => {
  renderMenu();
  await userEvent.click(screen.getByRole("button", { name: "More actions for Paper Girl" }));

  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Manual search" }));

  await userEvent.click(document.querySelector(".scrim") as HTMLElement);
  await waitFor(() => {
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

it("closes on Tab so focus cannot land behind the scrim", async () => {
  renderMenu();
  await userEvent.click(screen.getByRole("button", { name: "More actions for Paper Girl" }));

  await userEvent.keyboard("{Tab}");

  await waitFor(() => {
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

it("closes on Escape and returns focus to the trigger", async () => {
  renderMenu();
  const trigger = screen.getByRole("button", { name: "More actions for Paper Girl" });
  await userEvent.click(trigger);

  await userEvent.keyboard("{Escape}");

  await waitFor(() => {
    expect(screen.queryByRole("menu")).toBeNull();
  });
  expect(document.activeElement).toBe(trigger);
});

it("does not emit for a disabled item and names why", async () => {
  const onSelect = vi.fn();
  renderMenu(onSelect);
  await userEvent.click(screen.getByRole("button", { name: "More actions for Paper Girl" }));

  await userEvent.click(screen.getByRole("menuitem", { name: "Blocked" }));

  expect(onSelect).not.toHaveBeenCalled();
  expect(screen.getByRole("menu")).toBeTruthy();
});

it("is a sheet under the shell breakpoint", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  renderMenu();
  await userEvent.click(screen.getByRole("button", { name: "More actions for Paper Girl" }));

  expect(screen.getByRole("menu").className).toContain("sheet");
});
