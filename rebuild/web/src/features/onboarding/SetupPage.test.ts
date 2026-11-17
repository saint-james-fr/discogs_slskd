import { screen, waitFor } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { freshInstall, onboarded, page, renderApp } from "@/app/render-app";
import { type CommandError, pickFolder, type SettingsDto } from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";

vi.mock("@/shared/ipc/native", () => ({ openInBrowser: vi.fn(), pickFolder: vi.fn() }));

/** How a refused command arrives: Tauri rejects with the serialized `CommandError`, not an `Error`. */
const refuse = (message: string) => {
  const error: CommandError = { code: "invalid", message };
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the shape Tauri rejects with
  return Promise.reject(error);
};

const folders = { downloads: "/music/downloads", incomplete: "/music/incomplete", library: "/music/library" };

it("opens setup on a fresh install, whatever the address", async () => {
  mockCommands({ getSettings: () => freshInstall });
  const { router } = await renderApp("/release/7");

  expect(await screen.findByRole("heading", { level: 1, name: "Set up darksoulseek" })).toBeTruthy();
  expect(router.currentRoute.value.name).toBe("setup");
});

it("keeps the library closed until setup is finished, then opens it", async () => {
  let settings: SettingsDto = {
    ...freshInstall,
    folders,
    discogsConnected: true,
    discogsUsername: "collector",
  };
  mockCommands({
    getSettings: () => settings,
    finishOnboarding: () => {
      settings = { ...settings, onboardingDone: true };
      return settings;
    },
    listReleases: () => page([]),
  });
  const { router } = await renderApp("/setup");

  await router.push("/library");
  expect(router.currentRoute.value.name).toBe("setup");

  await userEvent.click(await screen.findByRole("button", { name: "Finish setup" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Library" })).toBeTruthy();
  await router.push("/setup");
  expect(router.currentRoute.value.name).toBe("library");
});

it("can't finish before the folders are saved and Discogs is connected", async () => {
  mockCommands({ getSettings: () => freshInstall });
  await renderApp("/setup");

  const finish = await screen.findByRole<HTMLButtonElement>("button", { name: "Finish setup" });
  expect(finish.disabled).toBe(true);
});

it("fills a folder from the native dialog and saves all three", async () => {
  vi.mocked(pickFolder).mockResolvedValue("/Volumes/Music/library");
  const saved = vi.fn((args: { folders: SettingsDto["folders"] }) => ({
    ...freshInstall,
    folders: args.folders,
  }));
  mockCommands({ getSettings: () => freshInstall, saveFolders: saved });
  await renderApp("/setup");

  await userEvent.type(await screen.findByLabelText("Downloads"), "/music/downloads");
  await userEvent.type(screen.getByLabelText("Incomplete downloads"), "/music/incomplete");
  await userEvent.click(screen.getByRole("button", { name: "Choose the library folder" }));
  expect(screen.getByLabelText<HTMLInputElement>("Library").value).toBe("/Volumes/Music/library");

  await userEvent.click(screen.getByRole("button", { name: "Save folders" }));

  await waitFor(() => {
    expect(saved).toHaveBeenCalledWith({
      folders: {
        downloads: "/music/downloads",
        incomplete: "/music/incomplete",
        library: "/Volumes/Music/library",
      },
    });
  });
  expect(await screen.findByText("Saved")).toBeTruthy();
});

it("says why a folder can't be used", async () => {
  mockCommands({
    getSettings: () => freshInstall,
    saveFolders: () => {
      return refuse("downloads must be an absolute path");
    },
  });
  await renderApp("/setup");

  await userEvent.type(await screen.findByLabelText("Downloads"), "music");
  await userEvent.type(screen.getByLabelText("Incomplete downloads"), "/i");
  await userEvent.type(screen.getByLabelText("Library"), "/l");
  await userEvent.click(screen.getByRole("button", { name: "Save folders" }));

  expect((await screen.findByRole("alert")).textContent).toBe("downloads must be an absolute path");
});

it("shows a refused Discogs token next to the field and never keeps it on screen once connected", async () => {
  let attempts = 0;
  mockCommands({
    getSettings: () => freshInstall,
    connectDiscogs: () => {
      attempts += 1;
      if (attempts === 1) {
        return refuse("Discogs refused that token.");
      }
      return { ...freshInstall, discogsConnected: true, discogsUsername: "collector" };
    },
  });
  await renderApp("/setup");

  const field = await screen.findByLabelText("Personal access token");
  await userEvent.type(field, "wrong");
  await userEvent.click(screen.getByRole("button", { name: "Connect" }));
  expect(await screen.findByText("Discogs refused that token.")).toBeTruthy();
  expect(field.getAttribute("aria-invalid")).toBe("true");

  await userEvent.click(screen.getByRole("button", { name: "Connect" }));

  expect(await screen.findByText(/Connected as collector/)).toBeTruthy();
  expect(screen.queryByLabelText("Personal access token")).toBeNull();
});

it("starts with the automatic stages off and saves a change at once", async () => {
  const saved = vi.fn((args: { preferences: SettingsDto["preferences"] }) => ({
    ...freshInstall,
    preferences: args.preferences,
  }));
  mockCommands({ getSettings: () => freshInstall, savePreferences: saved });
  await renderApp("/setup");

  const search = await screen.findByRole<HTMLInputElement>("switch", {
    name: "Search for wanted releases automatically",
  });
  const transfer = screen.getByRole<HTMLInputElement>("switch", {
    name: "Download the best match automatically",
  });
  expect(search.checked).toBe(false);
  expect(transfer.checked).toBe(false);

  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Lowest quality to download" }), "FLAC");

  await waitFor(() => {
    expect(saved).toHaveBeenCalledWith({
      preferences: { qualityFloor: "flac", autoSearch: false, autoTransfer: false },
    });
  });
});

it("an onboarded install skips setup", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => page([]) });
  const { router } = await renderApp("/setup");

  expect(router.currentRoute.value.name).toBe("library");
});
