import { fireEvent, screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { manualState, resetManualState } from "@/features/manual/manual-store";
import { mockApp, page, renderApp, row } from "./testing";

it("opens the library with ⌘1 by physical key, so it works on AZERTY too, and ignores key repeat", async () => {
  mockApp({ listReleases: () => page([row()]), getRelease: () => null });
  const { router } = await renderApp("/release/7");
  await screen.findByRole("heading", { name: "This release is not in the library" });

  await fireEvent.keyDown(window, { key: "&", code: "Digit1", metaKey: true, repeat: true });
  expect(router.currentRoute.value.name).toBe("release");

  await fireEvent.keyDown(window, { key: "&", code: "Digit1", metaKey: true });

  await waitFor(() => {
    expect(router.currentRoute.value.name).toBe("library");
  });
});

it("returns to a list with its filters and sort, not a reset list", async () => {
  mockApp({ listReleases: () => page([row()]) });
  const { router } = await renderApp("/library?genre=House&sort=year");
  await screen.findByRole("heading", { name: "Collection" });

  await router.push({ name: "help" });
  const rail = screen.getByRole("navigation", { name: "Main" });
  await userEvent.click(within(rail).getByRole("link", { name: /^Collection/ }));

  await waitFor(() => {
    expect(router.currentRoute.value.name).toBe("library");
  });
  expect(router.currentRoute.value.query).toMatchObject({ genre: "House", sort: "year" });
});

it("marks Active hunts and Manual search while work is running for them", async () => {
  mockApp({
    listReleases: () => page([row({ status: "hunting", hunting: true })]),
    getRelease: () => null,
  });
  manualState.searching = true;
  try {
    await renderApp("/help");
    const rail = await screen.findByRole("navigation", { name: "Main" });
    await waitFor(() => {
      expect(within(rail).getByRole("link", { name: /Active hunts/ }).textContent).toContain("Active now");
      expect(within(rail).getByRole("link", { name: /Manual search/ }).textContent).toContain("Active now");
    });
  } finally {
    resetManualState();
  }
});

it("badges a dev run's store and library, and turns loud on the live ones", async () => {
  mockApp({
    listReleases: () => page([row()]),
    getAppInfo: () => ({
      version: "3.4.0",
      dataDir: "/tmp/dev-store",
      dev: { mode: "web", store: "dev", library: "real" },
    }),
  });
  await renderApp("/library");

  const badge = await screen.findByText("DEV · store dev · library live");
  expect(badge.getAttribute("data-live")).toBe("true");
  expect(badge.getAttribute("title")).toBe("web run · /tmp/dev-store");
  // Brand and badge above every destination.
  const rail = screen.getByRole("navigation", { name: "Main" });
  expect(within(rail).getByRole("link", { name: "darksoulseek — Collection" })).toBeTruthy();
  expect(within(rail).getByText("DEV · store dev · library live")).toBe(badge);
});

it("shows no dev badge in the app the user launched", async () => {
  mockApp({ listReleases: () => page([row()]) });
  await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });
  expect(screen.queryByText(/^DEV · /)).toBeNull();
});

it("opens the narrow navigation drawer, closes it on Escape and on a route change", async () => {
  mockApp({ listReleases: () => page([row()]) });
  const { router } = await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });

  const toggle = screen.getByRole("button", { name: "Open navigation" });
  await userEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  await fireEvent.keyDown(window, { key: "Escape" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");

  await userEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await router.push({ name: "help" });
  await waitFor(() => {
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });
});

it("closes the drawer when the window grows past the shell breakpoint, releasing the page scroll lock", async () => {
  mockApp({ listReleases: () => page([row()]) });
  await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });

  const toggle = screen.getByRole("button", { name: "Open navigation" });
  await userEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  // jsdom has no matchMedia: stand in a desktop query for the resize the shell listens for.
  const original = Object.getOwnPropertyDescriptor(window, "matchMedia");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  try {
    await fireEvent(window, new Event("resize"));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  } finally {
    if (original === undefined) {
      delete (window as { matchMedia?: unknown }).matchMedia;
    } else {
      Object.defineProperty(window, "matchMedia", original);
    }
  }
});
