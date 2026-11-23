import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { autoIdle, mockApp, renderApp } from "@/app/testing";
import type { AutoView } from "@/shared/ipc";

it("shows each stage with what it owes, and why automation is holding back", async () => {
  mockApp({
    getAuto: () => ({
      ...autoIdle,
      searchOn: true,
      transferOn: true,
      paused: "volume_offline",
      hunts: 3,
      downloads: 1,
    }),
  });
  await renderApp("/auto");

  expect(await screen.findByText("3 releases wait for a hunt.")).toBeTruthy();
  expect(screen.getByText("1 release has something ready.")).toBeTruthy();
  // Scoped to the page's own status line: the rail has one too.
  const page = screen.getByRole("region", { name: "Auto" });
  expect(within(page).getByText(/library folder cannot be read/)).toBeTruthy();
  expect(screen.getByText("Paused")).toBeTruthy();
});

it("saves a stage the moment its switch moves", async () => {
  const savePreferences = vi.fn(
    () =>
      ({
        ...autoIdle,
        settings: undefined,
      }) as never,
  );
  mockApp({
    getAuto: () => ({ ...autoIdle, hunts: 2 }),
    savePreferences,
  });
  await renderApp("/auto");

  const switchFor = await screen.findByLabelText(/nobody has hunted/);
  await userEvent.click(switchFor);

  expect(savePreferences).toHaveBeenCalledWith({
    preferences: expect.objectContaining({ autoSearch: true }) as never,
  });
});

it("edits the window on a copy, and saves only when asked", async () => {
  const saveSchedule = vi.fn(({ schedule }: { schedule: AutoView["schedule"] }) => ({
    ...autoIdle,
    searchOn: true,
    paused: null,
    schedule,
  }));
  mockApp({
    getAuto: () => ({
      ...autoIdle,
      searchOn: true,
      paused: null,
      schedule: { startMinute: 60, endMinute: 480, days: [true, true, true, true, true, true, true] },
    }),
    saveSchedule,
  });
  await renderApp("/auto");

  expect(await screen.findByText("Automation runs 01:00–08:00, every day.")).toBeTruthy();

  const save = screen.getByRole("button", { name: "Save window" });
  expect(save.hasAttribute("disabled")).toBe(true);

  // Turning a day off changes the copy, not the store.
  const days = screen.getByRole("group", { name: "Days" });
  await userEvent.click(within(days).getByRole("button", { name: "Mon" }));
  expect(saveSchedule).not.toHaveBeenCalled();
  expect(save.hasAttribute("disabled")).toBe(false);

  await userEvent.click(save);
  expect(saveSchedule).toHaveBeenCalledWith({
    schedule: expect.objectContaining({
      days: [false, true, true, true, true, true, true],
    }) as never,
  });
});

it("turns both stages on from the master switch", async () => {
  let current = autoIdle;
  const savePreferences = vi.fn(
    ({ preferences }: { preferences: { autoSearch: boolean; autoTransfer: boolean } }) => {
      current = {
        ...current,
        searchOn: preferences.autoSearch,
        transferOn: preferences.autoTransfer,
        paused: preferences.autoSearch || preferences.autoTransfer ? null : "both_stages_off",
      };
      return {} as never;
    },
  );
  mockApp({
    getAuto: () => current,
    savePreferences,
  });
  await renderApp("/auto");

  await userEvent.click(await screen.findByRole("switch", { name: "Turn automation on" }));

  expect(savePreferences).toHaveBeenCalledWith({
    preferences: expect.objectContaining({ autoSearch: true, autoTransfer: true }) as never,
  });
  // The switch reads AutoView, not the settings copy: the save must refresh the page's own view.
  await waitFor(() => {
    expect(screen.getByRole("switch", { name: "Turn automation off" })).toBeTruthy();
  });
});

it("turns both stages off from the master switch", async () => {
  const savePreferences = vi.fn(() => ({}) as never);
  mockApp({
    getAuto: () => ({ ...autoIdle, searchOn: true, transferOn: true, paused: null }),
    savePreferences,
  });
  await renderApp("/auto");

  await userEvent.click(await screen.findByRole("switch", { name: "Turn automation off" }));

  expect(savePreferences).toHaveBeenCalledWith({
    preferences: expect.objectContaining({ autoSearch: false, autoTransfer: false }) as never,
  });
});

it("runs a pass on demand and says what it did", async () => {
  const runAutoPass = vi.fn(() => ({ started: 2, paused: null }));
  mockApp({
    getAuto: () => ({ ...autoIdle, searchOn: true, paused: null, hunts: 2 }),
    runAutoPass,
  });
  await renderApp("/auto");

  await userEvent.click(await screen.findByRole("button", { name: "Run a pass now" }));

  expect(runAutoPass).toHaveBeenCalled();
  // The page's own line, not the rail's status badge.
  expect(await screen.findByText("Started 2 releases.")).toBeTruthy();
});

it("cannot run a pass when both stages are off", async () => {
  mockApp({ getAuto: () => autoIdle });
  await renderApp("/auto");

  const run = await screen.findByRole("button", { name: "Run a pass now" });
  expect(run.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("Hunt and download wait for you.")).toBeTruthy();
});
