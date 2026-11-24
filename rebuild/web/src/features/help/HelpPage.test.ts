import { screen, waitFor, within } from "@testing-library/vue";
import { expect, it } from "vitest";

import { mockApp, renderApp } from "@/app/testing";

it("explains each part of the app and links to its page", async () => {
  mockApp();
  const { router } = await renderApp("/help");

  const help = await screen.findByRole("region", { name: "Help" });
  expect(within(help).getByRole("heading", { name: "Hunting from your collection" })).toBeTruthy();
  expect(within(help).getByRole("heading", { name: "Automatic stages" })).toBeTruthy();

  // Every section that describes a page links to it, so Help is a route map too.
  const library = within(help).getByRole("link", { name: "Your Discogs collection" });
  expect(library.getAttribute("href")).toContain("/library");
  const auto = within(help).getByRole("link", { name: "Auto" });
  expect(auto.getAttribute("href")).toContain("/auto");

  expect(router.currentRoute.value.name).toBe("help");
});

it("says which build this is, and leads to diagnostics", async () => {
  mockApp({ getAppInfo: () => ({ version: "3.4.0" }) });
  const { router } = await renderApp("/help");

  expect(await screen.findByText("Version 3.4.0")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Run diagnostics" })).toBeTruthy();
  expect(router.currentRoute.value.name).toBe("help");
});

it("shows how many releases are waiting on the user", async () => {
  mockApp({
    getNeedsYou: () => ({
      rows: [],
      badge: 2,
      cantFile: 0,
      contested: 0,
      incompleteAlbum: 0,
      outOfRetries: 0,
      searchStopped: 0,
      underYourFloor: 2,
      unverified: 0,
      notFoundYet: 0,
    }),
  });
  await renderApp("/help");

  const aside = await screen.findByRole("complementary", { name: "About this app" });
  await waitFor(() => {
    expect(aside.textContent).toContain("2 releases need a decision");
  });
});
