import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { mockApp, renderApp } from "@/app/testing";

it("shows the 4-step workflow overview and links into each part of the app", async () => {
  mockApp();
  const { router } = await renderApp("/help");

  const help = await screen.findByRole("region", { name: "Help & FAQ" });
  const workflow = within(help).getByRole("region", { name: "How darksoulseek works" });
  expect(within(help).getByRole("heading", { name: "Frequently asked questions" })).toBeTruthy();

  const collection = within(workflow).getByRole("link", { name: "Open Collection" });
  expect(collection.getAttribute("href")).toContain("/library");
  const auto = within(workflow).getByRole("link", { name: "Open Auto" });
  expect(auto.getAttribute("href")).toContain("/auto");
  const transfers = within(workflow).getByRole("link", { name: "Transfers" });
  expect(transfers.getAttribute("href")).toContain("/transfers");

  expect(router.currentRoute.value.name).toBe("help");
});

it("displays the app logo, build version, and diagnostics action", async () => {
  mockApp({ getAppInfo: () => ({ version: "3.4.0" }) });
  await renderApp("/help");

  const aside = await screen.findByRole("complementary", { name: "About this app" });
  const logo = within(aside).getByRole("img", { name: "darksoulseek logo" });
  expect(logo.getAttribute("src")).toBe("/logo.png");
  expect(await within(aside).findByText("Version 3.4.0")).toBeTruthy();
  expect(within(aside).getByRole("button", { name: "Run diagnostics" })).toBeTruthy();
});

it("filters FAQ items by topic and search query", async () => {
  mockApp();
  await renderApp("/help");

  const help = await screen.findByRole("region", { name: "Help & FAQ" });
  const autoFilter = within(help).getByRole("button", { name: "Auto" });
  await userEvent.click(autoFilter);

  expect(within(help).getByText(/How does Auto work/)).toBeTruthy();
  expect(within(help).queryByText(/How are search results ranked/)).toBeNull();

  await userEvent.click(within(help).getByRole("button", { name: "All" }));
  const search = within(help).getByRole("searchbox", { name: "Search help topics" });
  await userEvent.type(search, "50300");

  expect(within(help).getByText(/Why does Port forwarding matter/)).toBeTruthy();
  expect(within(help).queryByText(/What keyboard shortcuts are available/)).toBeNull();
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
