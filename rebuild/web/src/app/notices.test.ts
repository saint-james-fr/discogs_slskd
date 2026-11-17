import { screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import { events, type SettingsDto } from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";

import { freshInstall, renderApp } from "./render-app";

it("a missed notice refreshes everything on screen, settings included", async () => {
  let settings: SettingsDto = freshInstall;
  mockCommands({ getSettings: () => settings });
  await renderApp("/setup");
  expect(await screen.findByLabelText("Personal access token")).toBeTruthy();

  settings = { ...freshInstall, discogsConnected: true, discogsUsername: "collector" };
  await events.notice.emit({ kind: "invalidate_all" });

  expect(await screen.findByText(/Connected as collector/)).toBeTruthy();
});
