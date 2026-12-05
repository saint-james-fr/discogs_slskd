import { fireEvent, screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { manualState, resetManualState } from "@/features/manual/manual-store";
import { mockApp, page, renderApp, row } from "./testing";

afterEach(() => {
  vi.unstubAllGlobals();
});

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

it("folds the narrow drawer to the page's branch, one accordion branch at a time", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
  mockApp({ listReleases: () => page([row()]) });
  await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });

  await userEvent.click(screen.getByRole("button", { name: "Open navigation" }));
  const rail = screen.getByRole("navigation", { name: "Main" });
  const head = (name: string) => within(rail).getByRole("button", { name: new RegExp(`^${name}`) });

  // The page's own branch is open; the idle ones are folded, so the drawer fits a phone.
  expect(head("Library").getAttribute("aria-expanded")).toBe("true");
  expect(head("Hunt").getAttribute("aria-expanded")).toBe("false");
  expect(head("Needs you").getAttribute("aria-expanded")).toBe("false");
  expect(within(rail).queryByRole("link", { name: /Active hunts/ })).toBeNull();

  // Opening a second branch closes the first: the drawer never grows to fit two leaf lists at once.
  await userEvent.click(head("Hunt"));
  expect(head("Hunt").getAttribute("aria-expanded")).toBe("true");
  expect(head("Library").getAttribute("aria-expanded")).toBe("false");
  expect(within(rail).getByRole("link", { name: /Active hunts/ })).toBeTruthy();
  expect(within(rail).queryByRole("link", { name: /^Collection/ })).toBeNull();

  // The foot travels with the drawer, not after the leaves.
  expect(within(rail).getByRole("link", { name: "Statistics" })).toBeTruthy();
  expect(within(rail).getByRole("link", { name: "Help" })).toBeTruthy();
  expect(within(rail).getByRole("link", { name: "Settings" })).toBeTruthy();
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
