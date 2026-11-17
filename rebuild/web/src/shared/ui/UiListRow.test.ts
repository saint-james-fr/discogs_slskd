import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import UiListRow from "./UiListRow.vue";

it("selects when its title is clicked and marks itself current", async () => {
  const onSelect = vi.fn();
  render(UiListRow, {
    props: { title: "Tender Buttons", subtitle: "Broadcast", selected: true, onSelect },
    slots: { trailing: "<span>Hunting</span>" },
  });

  const main = screen.getByRole("button", { name: /Tender Buttons/ });
  await userEvent.click(main);

  expect(onSelect).toHaveBeenCalledOnce();
  expect(main.getAttribute("aria-current")).toBe("true");
  expect(main.textContent).toContain("Broadcast");
  expect(screen.getByText("Hunting")).toBeTruthy();
});

it("has no disclosure or details when it doesn't expand", () => {
  render(UiListRow, {
    props: { title: "Tender Buttons", expanded: true },
    slots: { details: "<p>Tracklist</p>" },
  });

  expect(screen.queryByRole("button", { name: /details/ })).toBeNull();
  expect(screen.queryByText("Tracklist")).toBeNull();
  expect(screen.getByRole("button", { name: "Tender Buttons" }).hasAttribute("aria-current")).toBe(false);
});

it("asks to expand, and shows its details once expanded", async () => {
  const onToggle = vi.fn();
  const view = render(UiListRow, {
    props: { title: "Tender Buttons", expandable: true, expanded: false, onToggle },
    slots: { details: "<p>Tracklist</p>" },
  });

  const disclosure = screen.getByRole("button", { name: "Show details" });
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Tracklist")).toBeNull();
  expect(disclosure.hasAttribute("aria-controls")).toBe(false);
  await userEvent.click(disclosure);
  expect(onToggle).toHaveBeenCalledOnce();

  await view.rerender({ expanded: true });

  const open = screen.getByRole("button", { name: "Hide details" });
  expect(open.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(open.getAttribute("aria-controls") ?? "")?.textContent).toBe("Tracklist");
});

it("puts its leading content outside the select button and can be compact", () => {
  render(UiListRow, {
    props: { title: "Tender Buttons", compact: true },
    slots: { leading: "<input type='checkbox' aria-label='Pick' />" },
  });

  const main = screen.getByRole("button", { name: "Tender Buttons" });
  expect(main.contains(screen.getByRole("checkbox", { name: "Pick" }))).toBe(false);
  expect(main.closest<HTMLElement>("[data-compact]")?.dataset.compact).toBe("true");
});
