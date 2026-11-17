import { screen, waitFor } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createWebHashHistory } from "vue-router";

import { onboarded, page, renderApp, row } from "@/app/testing";
import { openInBrowser, type ReleaseView } from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";

vi.mock("@/shared/ipc/native", () => ({ openInBrowser: vi.fn(), pickFolder: vi.fn() }));

const view: ReleaseView = {
  release: row({ id: 7, wanted: 2, filed: 1 }),
  genres: ["Electronic"],
  styles: ["Synth-pop"],
  label: "Warp Records",
  catalogNumber: "WARP 123",
  format: "Vinyl, LP, Album",
  coverUrl: null,
  discogsUrl: "https://www.discogs.com/release/1001",
  tracks: [
    { position: "A1", title: "Michael A Grammar", durationSeconds: 222, wanted: true, filed: true },
    { position: "A2", title: "Corporeal", durationSeconds: 65, wanted: true, filed: false },
    { position: "B1", title: "Interlude", durationSeconds: null, wanted: false, filed: false },
  ],
};

it("shows the catalog entry and the tracklist with each track's state", async () => {
  mockCommands({ getSettings: () => onboarded, getRelease: () => view });
  await renderApp("/release/7");

  expect(await screen.findByRole("heading", { level: 1, name: "Tender Buttons" })).toBeTruthy();
  expect(screen.getByText("Warp Records")).toBeTruthy();
  expect(screen.getByText("WARP 123")).toBeTruthy();
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows.map((tableRow) => tableRow.textContent)).toEqual([
    "A1Michael A Grammar3:42In library",
    "A2Corporeal1:05Wanted",
    "B1Interlude—Not wanted",
  ]);
});

it("opens the release on Discogs in the browser", async () => {
  mockCommands({ getSettings: () => onboarded, getRelease: () => view });
  await renderApp("/release/7");

  await userEvent.click(await screen.findByRole("button", { name: "Open on Discogs" }));

  expect(openInBrowser).toHaveBeenCalledWith("https://www.discogs.com/release/1001");
});

it("says so when the release is gone", async () => {
  mockCommands({ getSettings: () => onboarded, getRelease: () => null });
  await renderApp("/release/7");

  expect(await screen.findByRole("heading", { name: "This release is not in the library" })).toBeTruthy();
});

it("leads back to the list as it was when there is no history to go back through", async () => {
  mockCommands({
    getSettings: () => onboarded,
    listReleases: () => page([row({ id: 7 })]),
    getRelease: () => view,
  });
  const { router } = await renderApp("/library?genre=Electronic");

  await userEvent.click(await screen.findByRole("link", { name: "Tender Buttons" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Tender Buttons" })).toBeTruthy();
  expect(router.currentRoute.value.fullPath).toBe("/release/7");

  await userEvent.click(screen.getByRole("button", { name: "Library" }));

  expect(await screen.findByRole("region", { name: "Library" })).toBeTruthy();
  expect(router.currentRoute.value.fullPath).toBe("/library?genre=Electronic");
});

it("goes back through history when it was opened from the list", async () => {
  mockCommands({
    getSettings: () => onboarded,
    listReleases: () => page([row({ id: 7 })]),
    getRelease: () => view,
  });
  const { router } = await renderApp("/library?genre=Electronic", createWebHashHistory());
  const back = vi.spyOn(router, "back");

  await userEvent.click(await screen.findByRole("link", { name: "Tender Buttons" }));
  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  await userEvent.click(screen.getByRole("button", { name: "Library" }));

  await waitFor(() => {
    expect(router.currentRoute.value.fullPath).toBe("/library?genre=Electronic");
  });
  expect(back).toHaveBeenCalledOnce();
});

it("says why the browser did not open", async () => {
  vi.mocked(openInBrowser).mockRejectedValue(new Error("no default browser"));
  mockCommands({ getSettings: () => onboarded, getRelease: () => view });
  await renderApp("/release/7");

  await userEvent.click(await screen.findByRole("button", { name: "Open on Discogs" }));

  expect((await screen.findByRole("alert")).textContent).toContain("no default browser");
});

it("is named while it loads, keeps Library marked in the rail, and moves focus with each page", async () => {
  let resolve: (value: ReleaseView) => void = () => undefined;
  mockCommands({
    getSettings: () => onboarded,
    listReleases: () => page([row({ id: 7 })]),
    getRelease: () =>
      new Promise<ReleaseView>((done) => {
        resolve = done;
      }),
  });
  await renderApp("/library");

  await userEvent.click(await screen.findByRole("link", { name: "Tender Buttons" }));

  expect(await screen.findByRole("region", { name: "Release" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Library" }).getAttribute("aria-current")).toBe("page");
  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  resolve(view);
  await screen.findByRole("heading", { level: 1, name: "Tender Buttons" });
  await userEvent.click(screen.getByRole("button", { name: "Library" }));

  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Library" }));
  });
});
