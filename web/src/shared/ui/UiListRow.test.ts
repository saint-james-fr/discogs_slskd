import { render, screen } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";

import UiListRow from "./UiListRow.vue";

const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: "/release/:id", name: "release", component: { template: "<div />" } }],
});

const renderRow = (props: Record<string, unknown> = {}) =>
  render(UiListRow, {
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

it("is the list row every page draws: cover, the record on two lines, and its action", () => {
  const { container } = renderRow({ action: "Try now" });

  const link = screen.getByRole("link", { name: /Broadcast — Tender Buttons/ });
  expect(link.getAttribute("href")).toBe("/release/7");
  expect(link.textContent).toContain("2 tracks: A2, B1");
  // No URL is not no art: the disc placeholder holds the same footprint, so rows stay aligned.
  expect(container.querySelector(".cover")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try now" })).toBeTruthy();
  expect(container.querySelector(".list-row")).toBeTruthy();
});

it("emits the action without navigating, since the row is also a link", async () => {
  const onAction = vi.fn();
  render(UiListRow, {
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

it("draws an action cell even for a row that is only a link", () => {
  const { container } = renderRow();

  expect(screen.queryByRole("button")).toBeNull();
  // The column stays, so an actionless row does not pull its neighbours out of line.
  expect(container.querySelector(".act")).toBeTruthy();
});

it("carries the state cell as a variant, with a tone on the dot and the label always present", () => {
  const { container } = renderRow({
    stateHeadline: "Hunting",
    stateDetail: "2 tracks still missing",
    stateTone: "warn",
  });

  expect(screen.getByText("Hunting")).toBeTruthy();
  expect(screen.getByText("2 tracks still missing")).toBeTruthy();
  expect(container.querySelector(".dot")?.className).toContain("bg-warn");
  // The state is beside the stretched link, so the link is described by it rather than silently lacking it.
  const state = container.querySelector(".state");
  expect(screen.getByRole("link").getAttribute("aria-describedby")).toBe(state?.id);
});

it("lets a page put its own line under the state, replacing the detail copy", () => {
  const { container } = render(UiListRow, {
    props: {
      to: { name: "release", params: { id: 7 } },
      thumbUrl: null,
      artist: "Broadcast",
      title: "Tender Buttons",
      stateHeadline: "Hunting",
      stateDetail: "3 tracks still missing",
      meta: "Wantlist",
    },
    slots: {
      meta: '<span class="transfer-line">A2 from vinyl-keeper</span>',
      state: '<span class="track-bar">bar</span>',
    },
    global: { plugins: [router] },
  });

  expect(screen.getByText("Hunting")).toBeTruthy();
  expect(screen.queryByText("3 tracks still missing")).toBeNull();
  expect(container.querySelector(".state .track-bar")).toBeTruthy();
  expect(container.querySelector(".rec-meta .transfer-line")).toBeTruthy();
});

it("is the Maintenance shape with compact: no state cell, and the pick/cover cells are the caller's", () => {
  const { container } = render(UiListRow, {
    props: { title: "Loose.mp3", meta: "Music/Ivy/Unfiled.mp3", compact: true, stateHeadline: "ignored" },
    slots: {
      pick: '<input type="checkbox" aria-label="Select Loose.mp3" />',
      cover: '<span class="cover">art</span>',
    },
  });

  expect(screen.getByRole("checkbox", { name: "Select Loose.mp3" })).toBeTruthy();
  expect(container.querySelector(".state")).toBeNull();
  expect(container.querySelector(".list-row")?.getAttribute("data-compact")).toBe("");
  expect(screen.queryByRole("link")).toBeNull();
});

it("drops the meta line and shrinks the density when the library is compact", () => {
  const { container } = renderRow({ density: "compact" });

  expect(screen.queryByText("2 tracks: A2, B1")).toBeNull();
  expect(container.querySelector(".list-row")?.getAttribute("data-density")).toBe("compact");
});
