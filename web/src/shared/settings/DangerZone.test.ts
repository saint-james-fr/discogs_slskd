import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, nothingRunning, renderApp, stopped } from "@/app/testing";

it("offers nothing to stop when nothing is running", async () => {
  mockApp({ getRunning: () => nothingRunning });
  await renderApp("/settings?section=danger");

  const zone = await screen.findByRole("region", { name: "Danger zone" });
  const clear = await within(zone).findByRole("button", { name: "Clear search queue" });
  expect(clear.hasAttribute("disabled")).toBe(true);
  // Stopping work is destructive: every one of these is the danger variant, not a neutral button.
  expect(clear.getAttribute("data-variant")).toBe("danger");
  const downloads = within(zone).getByRole("button", { name: "Cancel all downloads" });
  expect(downloads.hasAttribute("disabled")).toBe(true);
  expect(downloads.getAttribute("data-variant")).toBe("danger");
  // The stages are already off, but "stop all automation" still clears the queue, so it stays available.
  const automation = within(zone).getByRole("button", { name: "Stop all automation" });
  expect(automation.hasAttribute("disabled")).toBe(false);
  expect(automation.getAttribute("data-variant")).toBe("danger");
  // And each action is the row's trailing control, vertically centered with its copy.
  for (const button of [clear, downloads, automation]) {
    expect(button.closest("[data-layout]")?.getAttribute("data-layout")).toBe("inline");
  }
});

it("asks before clearing the hunts, and says what it stopped", async () => {
  const clearSearchQueue = vi.fn(() => stopped({ hunts: 3 }));
  mockApp({
    getRunning: () => ({ ...nothingRunning, hunts: 3 }),
    clearSearchQueue,
  });
  await renderApp("/settings?section=danger");

  await userEvent.click(await screen.findByRole("button", { name: "Clear search queue" }));
  expect(clearSearchQueue).not.toHaveBeenCalled();
  expect(screen.getByText("Clear 3 hunts now?")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Yes, clear" }));

  expect(clearSearchQueue).toHaveBeenCalledTimes(1);
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/3 hunts cleared/)).toBeTruthy();
  });
  // The sentence that matters: this is not a delete.
  expect(within(page).getByText(/Nothing in your library was deleted/)).toBeTruthy();
});

it("cancels the downloads and says how many stopped", async () => {
  const cancelAllDownloads = vi.fn(() => stopped({ transfers: 2 }));
  mockApp({
    getRunning: () => ({ ...nothingRunning, transfers: 2 }),
    cancelAllDownloads,
  });
  await renderApp("/settings?section=danger");

  await userEvent.click(await screen.findByRole("button", { name: "Cancel all downloads" }));
  await userEvent.click(screen.getByRole("button", { name: "Yes, cancel" }));

  expect(cancelAllDownloads).toHaveBeenCalledTimes(1);
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/2 downloads stopped/)).toBeTruthy();
  });
});

it("turns the stages off, and takes the downloads only when the box is ticked", async () => {
  const stopAllAutomation = vi.fn(() => stopped({ automationOff: true, hunts: 1, transfers: 1 }));
  mockApp({
    getRunning: () => ({
      hunts: 1,
      transfers: 1,
      autoSearch: true,
      autoTransfer: false,
    }),
    stopAllAutomation,
  });
  await renderApp("/settings?section=danger");

  await userEvent.click(await screen.findByRole("checkbox", { name: "Also cancel active downloads" }));
  await userEvent.click(screen.getByRole("button", { name: "Stop all automation" }));
  await userEvent.click(screen.getByRole("button", { name: "Yes, stop" }));

  expect(stopAllAutomation).toHaveBeenCalledWith({ cancelDownloads: true });
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/Automatic stages are off/)).toBeTruthy();
  });
});

it("says so when a stop did not finish", async () => {
  mockApp({
    getRunning: () => ({ ...nothingRunning, hunts: 1 }),
    clearSearchQueue: () => stopped({ hunts: 0, failures: ["release 4: database is locked"] }),
  });
  await renderApp("/settings?section=danger");

  await userEvent.click(await screen.findByRole("button", { name: "Clear search queue" }));
  await userEvent.click(screen.getByRole("button", { name: "Yes, clear" }));

  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/1 could not be stopped/)).toBeTruthy();
  });
});
