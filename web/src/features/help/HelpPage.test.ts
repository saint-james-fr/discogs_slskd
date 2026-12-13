import { screen, within } from "@testing-library/vue";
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
  mockApp({ getAppInfo: () => ({ version: "3.4.0", dataDir: "/tmp/store", dev: null }) });
  await renderApp("/help");

  const aside = await screen.findByRole("complementary", { name: "About this app" });
  const logo = within(aside).getByRole("img", { name: "darksoulseek logo" });
  expect(logo.getAttribute("src")).toBe("/logo.png");
  expect(await within(aside).findByText("Version 3.4.0")).toBeTruthy();
  expect(await within(aside).findByText("Up to date")).toBeTruthy();
  expect(within(aside).getByRole("button", { name: "Run diagnostics" })).toBeTruthy();
});

it("offers a download when a newer desktop release is available", async () => {
  mockApp({
    getAppInfo: () => ({ version: "2.1.0", dataDir: "/tmp/store", dev: null }),
    checkForUpdate: () => ({
      status: "available",
      current: "2.1.0",
      latest: "2.2.0",
      notesUrl: "https://github.com/saint-james-fr/discogs_slskd/releases/tag/v2.2.0",
      action: {
        kind: "open_url",
        url: "https://github.com/saint-james-fr/discogs_slskd/releases/download/v2.2.0/darksoulseek_2.2.0_aarch64.dmg",
      },
      detail: null,
    }),
  });
  await renderApp("/help");

  const aside = await screen.findByRole("complementary", { name: "About this app" });
  expect(await within(aside).findByText("2.2.0 is available")).toBeTruthy();
  expect(within(aside).getByRole("button", { name: "Download 2.2.0" })).toBeTruthy();
  expect(within(aside).getByRole("button", { name: "Release notes" })).toBeTruthy();
});

it("shows the GHCR image when a server update is available", async () => {
  mockApp({
    getAppInfo: () => ({ version: "2.1.0", dataDir: "/tmp/store", dev: null }),
    checkForUpdate: () => ({
      status: "available",
      current: "2.1.0",
      latest: "2.2.0",
      notesUrl: "https://github.com/saint-james-fr/discogs_slskd/releases/tag/v2.2.0",
      action: {
        kind: "show_pull",
        image: "ghcr.io/saint-james-fr/darksoulseek:2.2.0",
        compose_hint: "docker compose pull && docker compose up -d",
      },
      detail: null,
    }),
  });
  await renderApp("/help");

  const aside = await screen.findByRole("complementary", { name: "About this app" });
  expect(await within(aside).findByText("ghcr.io/saint-james-fr/darksoulseek:2.2.0")).toBeTruthy();
  expect(within(aside).getByRole("button", { name: "Copy image and pull commands" })).toBeTruthy();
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
