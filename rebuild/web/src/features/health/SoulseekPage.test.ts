import { screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import type { EngineStatusDto } from "@/shared/ipc";

import { engineReady, mockApp, renderApp } from "@/app/testing";

const signingIn: EngineStatusDto = {
  ready: false,
  severity: "pending",
  detail: "Soulseek is still signing in (Connecting)…",
  listenPort: 50300,
};

it("asks again on mount, so a status that changed before the first read still shows", async () => {
  // The engine reached ready before the window opened: no `engine_changed` notice will announce it.
  mockApp({ getEngineStatus: () => engineReady });
  await renderApp("/soulseek");

  expect(await screen.findByText(/connected and signed in/)).toBeTruthy();
});

it("shows the pending line while the engine signs in", async () => {
  mockApp({ getEngineStatus: () => signingIn });
  await renderApp("/soulseek");

  expect(await screen.findByText(/still signing in/)).toBeTruthy();
});
