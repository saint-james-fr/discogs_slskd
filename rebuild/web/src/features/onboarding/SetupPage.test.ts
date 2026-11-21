import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { freshInstall, mockApp, onboarded, page, renderApp, TIER_ORDER } from "@/app/testing";
import { type CommandError, pickFolder, type SettingsDto } from "@/shared/ipc";

vi.mock("@/shared/ipc/native", () => ({ openInBrowser: vi.fn(), pickFolder: vi.fn() }));

/** How a refused command arrives: Tauri rejects with the serialized `CommandError`, not an `Error`. */
const refuse = (message: string) => {
  const error: CommandError = { code: "invalid", message };
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the shape Tauri rejects with
  return Promise.reject(error);
};

const folders = { downloads: "/music/downloads", incomplete: "/music/incomplete", library: "/music/library" };

it("opens setup on a fresh install, whatever the address", async () => {
  mockApp({ getSettings: () => freshInstall });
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
    soulseekUsername: "digger",
    soulseekPasswordSet: true,
    soulseekReady: true,
  };
  mockApp({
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

  expect(await screen.findByRole("heading", { level: 1, name: "Collection" })).toBeTruthy();
  await router.push("/setup");
  expect(router.currentRoute.value.name).toBe("library");
});

it("can't finish before the folders are saved and Discogs is connected", async () => {
  mockApp({ getSettings: () => freshInstall });
  await renderApp("/setup");

  const finish = await screen.findByRole<HTMLButtonElement>("button", { name: "Finish setup" });
  expect(finish.disabled).toBe(true);
});

it("can't finish before Soulseek is ready once folders and Discogs are done", async () => {
  mockApp({ getSettings: () => beforeSoulseek });
  await renderApp("/setup");

  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Finish setup" })).disabled).toBe(
    true,
  );
});

it("fills a folder from the native dialog and saves all three", async () => {
  vi.mocked(pickFolder).mockResolvedValue("/Volumes/Music/library");
  const saved = vi.fn((args: { folders: SettingsDto["folders"] }) => ({
    ...freshInstall,
    folders: args.folders,
  }));
  mockApp({ getSettings: () => freshInstall, saveFolders: saved });
  await renderApp("/setup");

  await userEvent.type(await screen.findByLabelText("Downloads"), "/music/downloads");
  await userEvent.type(screen.getByLabelText("Incomplete downloads"), "/music/incomplete");
  await userEvent.click(screen.getByRole("button", { name: "Choose… the library folder" }));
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
  mockApp({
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
  mockApp({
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
  mockApp({ getSettings: () => freshInstall, savePreferences: saved });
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
      preferences: {
        qualityFloor: "flac",
        tierOrder: TIER_ORDER,
        autoSearch: false,
        autoTransfer: false,
        autoIncludeWantlist: false,
        queueWaitMinutes: 5,
      },
    });
  });
});

it("an onboarded install skips setup", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([]) });
  const { router } = await renderApp("/setup");

  expect(router.currentRoute.value.name).toBe("library");
});

it("opens setup and says so when the settings can't be read", async () => {
  mockApp({
    getSettings: () => {
      throw new Error("store closed");
    },
  });
  const { router } = await renderApp("/library");

  expect((await screen.findByRole("alert")).textContent).toContain("Could not read the settings");
  expect(router.currentRoute.value.name).toBe("setup");
});

it("keeps two quick preference changes, each saved on top of the one before", async () => {
  const sent: SettingsDto["preferences"][] = [];
  const replies: (() => void)[] = [];
  mockApp({
    getSettings: () => freshInstall,
    savePreferences: ({ preferences }) => {
      sent.push(preferences);
      return new Promise<SettingsDto>((resolve) => {
        replies.push(() => {
          resolve({ ...freshInstall, preferences });
        });
      });
    },
  });
  await renderApp("/setup");

  const search = await screen.findByRole<HTMLInputElement>("switch", {
    name: "Search for wanted releases automatically",
  });
  const transfer = screen.getByRole<HTMLInputElement>("switch", {
    name: "Download the best match automatically",
  });
  await userEvent.click(search);
  await userEvent.click(transfer);
  expect(search.checked).toBe(true);
  expect(transfer.checked).toBe(true);

  replies[0]?.();
  await waitFor(() => {
    expect(sent).toHaveLength(2);
  });
  expect(transfer.checked).toBe(true);
  replies[1]?.();

  expect(sent[1]).toEqual({
    qualityFloor: null,
    tierOrder: TIER_ORDER,
    autoSearch: true,
    autoTransfer: true,
    autoIncludeWantlist: false,
    queueWaitMinutes: 5,
  });
  await waitFor(() => {
    expect(search.checked && transfer.checked).toBe(true);
  });
});

it("connects with Enter and clears a refusal once the token is edited", async () => {
  let attempts = 0;
  mockApp({
    getSettings: () => freshInstall,
    connectDiscogs: () => {
      attempts += 1;
      return attempts === 1
        ? refuse("Discogs refused that token.")
        : { ...freshInstall, discogsConnected: true, discogsUsername: "collector" };
    },
  });
  await renderApp("/setup");

  const field = await screen.findByLabelText("Personal access token");
  await userEvent.type(field, "wrong{Enter}");
  expect(await screen.findByText("Discogs refused that token.")).toBeTruthy();
  await userEvent.type(field, "2");
  expect(screen.queryByText("Discogs refused that token.")).toBeNull();

  await userEvent.type(field, "{Enter}");

  expect(await screen.findByText(/Connected as collector/)).toBeTruthy();
});

it("says why Discogs could not be disconnected", async () => {
  mockApp({
    getSettings: () => ({ ...freshInstall, discogsConnected: true, discogsUsername: "collector" }),
    disconnectDiscogs: () => refuse("The keychain is locked."),
  });
  await renderApp("/setup");

  await userEvent.click(await screen.findByRole("button", { name: "Disconnect" }));

  expect((await screen.findByRole("alert")).textContent).toContain("The keychain is locked.");
});

it("says why the folder picker did not open", async () => {
  vi.mocked(pickFolder).mockRejectedValue(new Error("dialog unavailable"));
  mockApp({ getSettings: () => freshInstall });
  await renderApp("/setup");

  await userEvent.click(await screen.findByRole("button", { name: "Choose… the library folder" }));

  expect((await screen.findByRole("alert")).textContent).toContain("dialog unavailable");
});

const beforeSoulseek: SettingsDto = {
  ...freshInstall,
  folders,
  discogsConnected: true,
  discogsUsername: "collector",
};

it("can't finish before Soulseek is ready once folders and Discogs are done", async () => {
  mockApp({ getSettings: () => beforeSoulseek });
  await renderApp("/setup");

  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Finish setup" })).disabled).toBe(
    true,
  );
});

it("saves a Soulseek account for the app, keeping the password out of the page", async () => {
  const saved = vi.fn((args: { username: string; password: string; confirmSwap: boolean }) => ({
    ...beforeSoulseek,
    soulseekUsername: args.username.trim(),
    soulseekPasswordSet: true,
    soulseekReady: true,
  }));
  mockApp({ getSettings: () => beforeSoulseek, saveSoulseekAccount: saved });
  await renderApp("/setup");
  const finish = await screen.findByRole<HTMLButtonElement>("button", { name: "Finish setup" });
  expect(finish.disabled).toBe(true);

  await userEvent.type(screen.getByLabelText("Soulseek username"), "digger");
  await userEvent.type(screen.getByLabelText("Soulseek password"), "hunter2{Enter}");

  expect(await screen.findByText("Signs in as digger.")).toBeTruthy();
  expect(saved).toHaveBeenCalledWith({ username: "digger", password: "hunter2", confirmSwap: false });
  expect(screen.getByLabelText<HTMLInputElement>("Soulseek password").value).toBe("");
  expect(screen.getByLabelText<HTMLInputElement>("Soulseek password").placeholder).toBe(
    "Saved; leave blank to keep it",
  );
  expect(finish.disabled).toBe(false);
});

it("asks before replacing the account the app signs in with", async () => {
  const saved = vi.fn((args: { username: string; password: string; confirmSwap: boolean }) => ({
    ...onboarded,
    soulseekUsername: args.username,
  }));
  mockApp({ getSettings: () => ({ ...onboarded, onboardingDone: false }), saveSoulseekAccount: saved });
  await renderApp("/setup");

  const username = await screen.findByLabelText("Soulseek username");
  await userEvent.clear(username);
  await userEvent.type(username, "crate-digger");
  await userEvent.type(screen.getByLabelText("Soulseek password"), "other");
  await userEvent.click(screen.getByRole("button", { name: "Save account" }));

  expect((await screen.findByRole("alert")).textContent).toContain(
    "This install signs in as digger. Saving crate-digger signs digger out of the app.",
  );
  expect(saved).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Replace digger" }));

  await waitFor(() => {
    expect(saved).toHaveBeenCalledWith({ username: "crate-digger", password: "other", confirmSwap: true });
  });
});

it("connects to the user's own slskd once it answers, and says why it didn't", async () => {
  let attempts = 0;
  mockApp({
    getSettings: () => beforeSoulseek,
    useExternalEngine: ({ url }) => {
      attempts += 1;
      return attempts === 1
        ? refuse("slskd refused this API key")
        : {
            ...beforeSoulseek,
            engine: { kind: "external", url: `${url}/` },
            externalKeySet: true,
            soulseekReady: true,
          };
    },
  });
  await renderApp("/setup");

  await userEvent.click(await screen.findByRole("radio", { name: "My own slskd" }));
  await userEvent.type(screen.getByLabelText("slskd address"), "http://nas:5030");
  await userEvent.type(screen.getByLabelText("slskd API key"), "wrong{Enter}");
  expect(await screen.findByText("slskd refused this API key")).toBeTruthy();

  await userEvent.clear(screen.getByLabelText("slskd API key"));
  await userEvent.type(screen.getByLabelText("slskd API key"), "right{Enter}");

  expect(await screen.findByText("Connected to http://nas:5030/.")).toBeTruthy();
});

it("explains port forwarding and checks the port from outside", async () => {
  mockApp({
    getSettings: () => beforeSoulseek,
    checkListenPort: () => ({
      port: 50300,
      reachable: false,
      detail: "Port 50300 is closed from the internet at 203.0.113.7.",
    }),
  });
  await renderApp("/setup");

  expect(await screen.findByText(/send you search results on TCP port 50300\./)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Check the port" }));

  expect(await screen.findByText("Closed")).toBeTruthy();
  expect(screen.getByText("Port 50300 is closed from the internet at 203.0.113.7.")).toBeTruthy();
});

it("shows why going back to the built-in slskd failed", async () => {
  mockApp({
    getSettings: () => ({
      ...onboarded,
      onboardingDone: false,
      engine: { kind: "external", url: "http://nas:5030" },
      externalKeySet: true,
    }),
    useBundledEngine: () => refuse("Another slskd is still running."),
  });
  await renderApp("/setup");

  await userEvent.click(screen.getByRole("radio", { name: "Built in" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Another slskd is still running.");
  expect(screen.getByRole("radio", { name: "My own slskd" }).getAttribute("aria-checked")).toBe("true");
});

it("moves a format up the order candidates rank by", async () => {
  const saved = vi.fn((args: { preferences: SettingsDto["preferences"] }) => ({
    ...freshInstall,
    preferences: args.preferences,
  }));
  mockApp({ getSettings: () => freshInstall, savePreferences: saved });
  await renderApp("/setup");

  const order = await screen.findByRole("list", { name: "Format order" });
  expect(
    within(order)
      .getAllByRole("listitem")
      .map((item) => item.textContent.trim()),
  ).toEqual(["WAV", "FLAC", "ALAC", "MP3 320", "MP3 below 320", "Any other format"]);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Move WAV up" }).disabled).toBe(true);

  await userEvent.click(screen.getByRole("button", { name: "Move FLAC up" }));

  await waitFor(() => {
    expect(saved).toHaveBeenCalledWith({
      preferences: {
        ...freshInstall.preferences,
        tierOrder: ["flac", "wav", "alac", "mp3_320", "mp3_low", "other"],
      },
    });
  });
});

it("offers today's library only when it is actually on this Mac", async () => {
  mockApp({ getSettings: () => freshInstall });
  await renderApp("/setup");

  expect(await screen.findByRole("heading", { level: 1, name: "Set up darksoulseek" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Import my library" })).toBeNull();
});

it("says what the import would bring over, and how much it did", async () => {
  mockApp({
    getSettings: () => freshInstall,
    getLegacyStatus: () => ({ found: true, releases: 1204, files: 9310, hasEnv: true }),
    importLegacy: () => ({
      releases: 1204,
      skipped: 0,
      guessedTracks: 9102,
      unreadableFiles: 8,
      settings: ["folders.library"],
      secrets: ["discogs-token"],
      folders: 2,
      envFound: true,
    }),
  });
  await renderApp("/setup");

  expect(await screen.findByText(/1204 releases and 9310 files/)).toBeTruthy();
  await userEvent.click(await screen.findByRole("button", { name: "Import my library" }));

  expect(await screen.findByText(/Brought over 1204 releases/)).toBeTruthy();
  // The button does not invite a second press, though a second import would only add what is new.
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Imported" });
  expect(button.disabled).toBe(true);
});

it("asks for nothing when the old app supplied everything", async () => {
  // The import fills the folders and both accounts: settings say so once it has run.
  let settings = freshInstall;
  mockApp({
    getSettings: () => settings,
    getLegacyStatus: () => ({ found: true, releases: 2830, files: 8681, hasEnv: true }),
    importLegacy: () => {
      settings = { ...onboarded, onboardingDone: false };
      return {
        releases: 2830,
        skipped: 0,
        guessedTracks: 8566,
        unreadableFiles: 0,
        settings: [],
        secrets: ["discogs-token", "slskd-api-key", "soulseek-password"],
        folders: 3,
        envFound: true,
      };
    },
  });
  await renderApp("/setup");

  await userEvent.click(await screen.findByRole("button", { name: "Import my library" }));

  // One button, then the finish. No folder pickers, no token box, no account fields.
  expect(await screen.findByRole("button", { name: "Finish setup" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save folders" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save account" })).toBeNull();
  expect(screen.queryByLabelText("Personal access token")).toBeNull();
});

it("names what the old app had no value for, so the user sets only that", async () => {
  // Folders came across; the accounts did not.
  let settings = freshInstall;
  mockApp({
    getSettings: () => settings,
    getLegacyStatus: () => ({ found: true, releases: 2830, files: 8681, hasEnv: true }),
    importLegacy: () => {
      settings = {
        ...freshInstall,
        folders,
        onboardingDone: false,
      };
      return {
        releases: 2830,
        skipped: 0,
        guessedTracks: 8566,
        unreadableFiles: 0,
        settings: [],
        secrets: [],
        folders: 3,
        envFound: true,
      };
    },
  });
  await renderApp("/setup");

  await userEvent.click(await screen.findByRole("button", { name: "Import my library" }));

  expect(await screen.findByText(/no Discogs connection, Soulseek account/)).toBeTruthy();
});

it("says the library is already here rather than reading as a failed import", async () => {
  let settings = freshInstall;
  mockApp({
    getSettings: () => settings,
    getLegacyStatus: () => ({ found: true, releases: 2830, files: 8658, hasEnv: true }),
    importLegacy: () => {
      settings = { ...onboarded, onboardingDone: false };
      return {
        releases: 0,
        skipped: 2830,
        guessedTracks: 0,
        unreadableFiles: 0,
        settings: [],
        secrets: ["discogs-token", "slskd-api-key", "soulseek-password"],
        folders: 3,
        envFound: true,
      };
    },
  });
  await renderApp("/setup");

  await userEvent.click(await screen.findByRole("button", { name: "Import my library" }));

  expect(await screen.findByText(/Your library was already here: 2830 releases/)).toBeTruthy();
  expect(screen.queryByText(/Brought over 0 releases/)).toBeNull();
});
