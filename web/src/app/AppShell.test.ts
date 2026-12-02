import { fireEvent, screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { type EngineStatusDto, events } from "@/shared/ipc";

import { manualState, resetManualState } from "@/features/manual/manual-store";
import { engineReady, mockApp, page, renderApp, row } from "./testing";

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

it("turns the engine light orange while it connects and green once it is signed in", async () => {
  let status: EngineStatusDto = {
    ready: false,
    severity: "pending",
    detail: "Starting Soulseek…",
    listenPort: 50300,
  };
  mockApp({ listReleases: () => page([row()]), getEngineStatus: () => status });
  await renderApp("/library");

  const starting = await screen.findByRole("link", { name: "Soulseek engine: Starting" });
  // The first paint has no status yet; the core's own sentence arrives with the query.
  await waitFor(() => {
    expect(starting.getAttribute("title")).toBe("Starting Soulseek…");
  });

  status = engineReady;
  await events.notice.emit({ kind: "engine_changed" });

  const connected = await screen.findByRole("link", { name: "Soulseek engine: Connected" });
  expect(connected.getAttribute("title")).toBe("Soulseek is connected and signed in.");
});

it("turns it red with the reason, over no page of its own", async () => {
  mockApp({
    listReleases: () => page([row()]),
    getEngineStatus: () => ({
      ready: false,
      severity: "fail",
      detail: "Port 50300 is already in use, so Soulseek cannot accept connections.",
      listenPort: 50300,
    }),
  });
  await renderApp("/library");

  const offline = await screen.findByRole("link", { name: "Soulseek engine: Offline" });
  expect(offline.getAttribute("title")).toContain("Port 50300 is already in use");
  // Nothing sits over the page the reader is on: the list is whole and no alert is raised.
  await screen.findByRole("heading", { name: "Collection" });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("turns it red when the status cannot be read", async () => {
  mockApp({
    listReleases: () => page([row()]),
    getEngineStatus: () => {
      throw new Error("store closed");
    },
  });
  await renderApp("/library");

  const offline = await screen.findByRole("link", { name: "Soulseek engine: Offline" });
  expect(offline.getAttribute("title")).toBe("The app could not read the Soulseek status.");
});

it("opens the Soulseek settings from the engine light", async () => {
  mockApp({ listReleases: () => page([row()]) });
  const { router } = await renderApp("/library");

  await userEvent.click(await screen.findByRole("link", { name: "Soulseek engine: Connected" }));

  await waitFor(() => {
    expect(router.currentRoute.value.name).toBe("settings");
  });
  expect(router.currentRoute.value.query).toMatchObject({ section: "soulseek" });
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
  // Brand, then the badge, above every destination.
  const rail = screen.getByRole("navigation", { name: "Main" });
  expect(rail.firstElementChild?.getAttribute("aria-label")).toBe("darksoulseek — Collection");
  expect(rail.children[1]?.textContent).toContain("DEV · store dev · library live");
});

it("shows no dev badge in the app the user launched", async () => {
  mockApp({ listReleases: () => page([row()]) });
  await renderApp("/library");
  await screen.findByRole("heading", { name: "Collection" });
  expect(screen.queryByText(/^DEV · /)).toBeNull();
});
