import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";

import UiReleaseRow from "./UiReleaseRow.vue";

const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: "/release/:id", name: "release", component: { template: "<div />" } }],
});

const renderRow = (props: Record<string, unknown> = {}) =>
  render(UiReleaseRow, {
    props: {
      to: { name: "release", params: { id: 7 } },
      thumbUrl: null,
      artist: "Broadcast",
      title: "Tender Buttons",
      meta: "2 tracks: A2, B1",
      ...props,
    },
    global: { plugins: [router] },
  });

it("is the list row every page draws: cover box, the record on two lines, and its action", () => {
  renderRow({ action: "Try now" });

  const link = screen.getByRole("link", { name: /Broadcast — Tender Buttons/ });
  expect(link.getAttribute("href")).toBe("/release/7");
  expect(link.textContent).toContain("2 tracks: A2, B1");
  // No URL is not no art: the disc placeholder holds the same footprint, so rows stay aligned.
  expect(link.querySelector(".cover")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try now" })).toBeTruthy();
});

it("emits the action without navigating, since the row is also a link", async () => {
  const onAction = vi.fn();
  render(UiReleaseRow, {
    props: {
      to: { name: "release", params: { id: 7 } },
      thumbUrl: null,
      artist: "A",
      title: "B",
      action: "Retry",
    },
    attrs: { onAction },
    global: { plugins: [router] },
  });

  await userEvent.click(screen.getByRole("button", { name: "Retry" }));

  expect(onAction).toHaveBeenCalledOnce();
  expect(router.currentRoute.value.name).not.toBe("release");
});

it("draws no action cell content for a row that is only a link", () => {
  renderRow();

  expect(screen.queryByRole("button")).toBeNull();
  // The column stays, so an actionless row does not pull its neighbours out of line.
  expect(screen.getByRole("link").querySelector(".act")).toBeTruthy();
});
