import { screen, waitFor } from "@testing-library/vue";
import { expect, it } from "vitest";

import { events, type SettingsDto } from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";

import { engineReady, freshInstall, mockApp, page, renderApp, row } from "./testing";

it("a missed notice refreshes everything on screen, settings included", async () => {
  let settings: SettingsDto = freshInstall;
  mockCommands({ getSettings: () => settings });
  await renderApp("/setup");
  expect(await screen.findByLabelText("Personal access token")).toBeTruthy();

  settings = { ...freshInstall, discogsConnected: true, discogsUsername: "collector" };
  await events.notice.emit({ kind: "invalidate_all" });

  expect(await screen.findByText(/Connected as collector/)).toBeTruthy();
});

it("an engine notice asks for the engine status again", async () => {
  let asked = 0;
  mockApp({
    listReleases: () => page([row()]),
    getEngineStatus: () => {
      asked += 1;
      return engineReady;
    },
  });
  await renderApp("/library");
  await screen.findByText("Soulseek ready");
  expect(asked).toBe(1);

  await events.notice.emit({ kind: "engine_changed" });

  await waitFor(() => {
    expect(asked).toBe(2);
  });
});

it("a ranking notice asks for the open release page again, not the list", async () => {
  const asked: string[] = [];
  mockApp({
    listReleases: () => {
      asked.push("list");
      return page([row({ id: 7 })]);
    },
    getRelease: () => {
      asked.push("release");
      return null;
    },
  });
  await renderApp("/release/7");
  await screen.findByRole("heading", { name: "This release is not in the library" });

  await events.notice.emit({ kind: "ranking_changed" });

  await waitFor(() => {
    expect(asked).toEqual(["release", "release"]);
  });
});
