import { screen, waitFor } from "@testing-library/vue";
import { expect, it } from "vitest";

import { events, type SettingsDto } from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";

import { engineStatusQuery } from "./queries";
import { freshInstall, onboarded, renderApp } from "./testing";

it("a missed notice refreshes everything on screen, settings included", async () => {
  let settings: SettingsDto = freshInstall;
  mockCommands({ getSettings: () => settings });
  await renderApp("/setup");
  expect(await screen.findByLabelText("Personal access token")).toBeTruthy();

  settings = { ...freshInstall, discogsConnected: true, discogsUsername: "collector" };
  await events.notice.emit({ kind: "invalidate_all" });

  expect(await screen.findByText(/Connected as collector/)).toBeTruthy();
});

it("an engine notice makes the engine status stale", async () => {
  mockCommands({
    getSettings: () => onboarded,
    getEngineStatus: () => ({ ready: true, severity: "ok", detail: "Soulseek is connected and signed in." }),
  });
  const { queryClient } = await renderApp("/");
  await queryClient.query(engineStatusQuery);
  expect(queryClient.getQueryState(engineStatusQuery.queryKey)?.isInvalidated).toBe(false);

  await events.notice.emit({ kind: "engine_changed" });

  await waitFor(() => {
    expect(queryClient.getQueryState(engineStatusQuery.queryKey)?.isInvalidated).toBe(true);
  });
});
