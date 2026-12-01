import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import UiPageHeader from "./UiPageHeader.vue";

it("titles the page and drags the window from its title and status", () => {
  render(UiPageHeader, {
    props: { title: "Library", titleId: "library-title" },
    slots: { status: "<span>Syncing…</span>", actions: "<button>Sync</button>" },
  });

  const heading = screen.getByRole("heading", { level: 1, name: "Library" });
  expect(heading.id).toBe("library-title");
  expect(heading.closest("header")?.hasAttribute("data-tauri-drag-region")).toBe(true);
  expect(heading.hasAttribute("data-tauri-drag-region")).toBe(true);
  expect(screen.getByText("Syncing…").parentElement?.hasAttribute("data-tauri-drag-region")).toBe(true);
  expect(screen.getByRole("button", { name: "Sync" })).toBeTruthy();
});

it("renders only the title when there is no status or action", () => {
  render(UiPageHeader, { props: { title: "Hunt" } });

  const header = screen.getByRole("heading", { name: "Hunt" }).closest("header");
  expect(header?.children).toHaveLength(1);
});
