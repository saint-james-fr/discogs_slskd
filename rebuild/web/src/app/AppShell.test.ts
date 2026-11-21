import { fireEvent, screen, waitFor } from "@testing-library/vue";
import { expect, it } from "vitest";

import { type EngineStatusDto, events } from "@/shared/ipc";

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

it("shows the Soulseek status in the rail and follows its changes", async () => {
  let status: EngineStatusDto = {
    ready: false,
    severity: "pending",
    detail: "Starting Soulseek…",
    listenPort: 50300,
  };
  mockApp({ listReleases: () => page([row()]), getEngineStatus: () => status });
  await renderApp("/library");

  const line = await screen.findByRole("status", { name: "Soulseek status" });
  await waitFor(() => {
    expect(line.textContent).toBe("Soulseek connecting");
  });

  status = engineReady;
  await events.notice.emit({ kind: "engine_changed" });

  await waitFor(() => {
    expect(screen.getByRole("status", { name: "Soulseek status" }).textContent).toBe("Soulseek ready");
  });
});

it("says why the engine stopped above the page, not inside the rail", async () => {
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

  const notice = await screen.findByRole("alert");
  expect(notice.textContent).toContain("Soulseek needs you");
  expect(notice.textContent).toContain("Port 50300 is already in use");
  expect(screen.getByRole("link", { name: "Open Settings" })).toBeTruthy();
  expect(screen.getByRole("status", { name: "Soulseek status" }).textContent).toBe("Soulseek needs you");

  await screen.findByRole("heading", { name: "Collection" });
});

it("says when the Soulseek status can't be read", async () => {
  mockApp({
    listReleases: () => page([row()]),
    getEngineStatus: () => {
      throw new Error("store closed");
    },
  });
  await renderApp("/library");

  expect((await screen.findByRole("alert")).textContent).toContain(
    "The app could not read the Soulseek status.",
  );
});
