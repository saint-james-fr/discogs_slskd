import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";

import UiTabRow, { type TabItem } from "./UiTabRow.vue";

const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: "/library", name: "library", component: { template: "<div />" } }],
});

const tabs: TabItem[] = [
  { key: "", label: "All", to: { name: "library" }, count: 3 },
  { key: "hunting", label: "Hunting", to: { name: "library", query: { status: "hunting" } }, count: 1 },
  {
    key: "complete",
    label: "In library",
    to: { name: "library", query: { status: "complete" } },
    count: 0,
    disabled: true,
  },
];

const renderTabs = (current: string | null) =>
  render(UiTabRow, { props: { tabs, current, label: "Status" }, global: { plugins: [router] } });

it("draws one link per tab, each with its count, the open one marked", () => {
  renderTabs("hunting");

  const nav = screen.getByRole("navigation", { name: "Status" });
  const links = nav.querySelectorAll("a");
  expect(links).toHaveLength(3);
  expect(screen.getByRole("link", { name: /Hunting/ }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("link", { name: /^All/ }).getAttribute("aria-current")).toBeNull();
  expect(screen.getByRole("link", { name: /^All/ }).textContent).toContain("3");
});

/** An empty status keeps its slot but cannot be picked, so the row does not shift as releases move through states. */
it("keeps an empty tab in place, out of reach and out of the tab order", () => {
  renderTabs("hunting");

  const empty = screen.getByRole("link", { name: /In library/ });
  expect(empty.getAttribute("aria-disabled")).toBe("true");
  expect(empty.getAttribute("tabindex")).toBe("-1");
});
