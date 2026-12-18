import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { nextTick } from "vue";

import { transfersDetailsKey } from "@/app/queries";
import { mockApp, onboarded, renderApp, row } from "@/app/testing";
import type { ActiveTransferDto, ActiveTransferLineDto, CommandError } from "@/shared/ipc";

/** How a refused command arrives: Tauri rejects with the serialized `CommandError`, not an `Error`. */
const refuse = (message: string) => {
  const error: CommandError = { code: "unavailable", message };
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the shape Tauri rejects with
  return Promise.reject(error);
};

const queuedTransfer: ActiveTransferDto = {
  position: "1",
  peer: "flac-a",
  state: {
    kind: "queued_at_peer",
    queued_since: 1_700_000_000_000,
    moves_on_at: 1_700_000_300_000,
  },
  bytesPerSecond: null,
  expectedSize: 9_600_000,
};

const downloadingTransfer: ActiveTransferDto = {
  position: "2",
  peer: "flac-b",
  state: { kind: "in_progress", bytes: 4_000_000 },
  bytesPerSecond: 1_200_000,
  expectedSize: 9_600_000,
};

const line = (id: number, transfer: ActiveTransferDto): ActiveTransferLineDto => ({
  release: row({ id, status: "transferring", filed: 1, wanted: 3 }),
  transfer,
});

it("lists the files moving first", async () => {
  mockApp({
    getSettings: () => onboarded,
    listActiveTransfers: () => [line(5, downloadingTransfer)],
  });
  vi.setSystemTime(new Date(1_700_000_000_000));
  await renderApp("/transfers");

  expect(await screen.findByRole("heading", { level: 1, name: "Transfers" })).toBeTruthy();
  expect(await screen.findByText(/2 from flac-b/)).toBeTruthy();
  // The row's text says what is moving; the bar beside it says how far.
  const progress = await screen.findByRole("progressbar", { name: "2 from flac-b" });
  expect(progress.getAttribute("aria-valuenow")).toBe("4000000");
  expect(progress.getAttribute("aria-valuemax")).toBe("9600000");
  vi.useRealTimers();
});

it("counts and splits transfers by the tab that means them, each tab its own address", async () => {
  mockApp({
    listActiveTransfers: () => [line(5, queuedTransfer), line(6, downloadingTransfer)],
  });
  const { router } = await renderApp("/transfers");

  const tabs = () => within(screen.getByRole("navigation", { name: "Transfer state" })).getAllByRole("link");
  // Downloading is the landing tab; queued is the other half. The counts are the transfers, not the releases:
  // two releases, one file queued and one moving.
  await waitFor(() => {
    expect(tabs().map((tab) => tab.textContent.replace(/\s+/g, ""))).toEqual(["Downloading1", "Queued1"]);
  });

  await userEvent.click(
    within(screen.getByRole("navigation", { name: "Transfer state" })).getByRole("link", { name: /Queued/ }),
  );

  // The tab is in the address, so a link to "what is queued" is a real link.
  expect(router.currentRoute.value.query).toEqual({ tab: "queued" });
  // The rows, not the <ul>: tests stub TransitionGroup, which renders the tag only in the browser.
  expect(await screen.findByText(/1 from flac-a/)).toBeTruthy();
  expect(screen.queryByText(/2 from flac-b/)).toBeNull();
});

it("draws a bar only once bytes are moving, not while a file waits at a peer", async () => {
  mockApp({
    listActiveTransfers: () => [line(5, queuedTransfer)],
  });
  await renderApp("/transfers?tab=queued");

  expect(await screen.findByText(/1 from flac-a/)).toBeTruthy();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("gives each empty tab its own words", async () => {
  mockApp({ listActiveTransfers: () => [] });
  const { router } = await renderApp("/transfers");

  expect(await screen.findByRole("heading", { name: "Nothing downloading" })).toBeTruthy();
  await router.push("/transfers?tab=queued");
  expect(await screen.findByRole("heading", { name: "Nothing queued at a peer" })).toBeTruthy();
});

it("cancels one file without touching the rest of the release", async () => {
  const cancelTransfer = vi.fn(() => null);
  mockApp({
    listActiveTransfers: () => [line(5, downloadingTransfer)],
    cancelTransfer,
  });
  await renderApp("/transfers");

  await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));

  expect(cancelTransfer).toHaveBeenCalledWith({ releaseId: 5, position: "2" });
});

it("keeps queued lines when a later details refetch fails", async () => {
  let refuseDetails = false;
  const listActiveTransfers = vi.fn((): ActiveTransferLineDto[] | Promise<ActiveTransferLineDto[]> => {
    if (refuseDetails) {
      return refuse("store busy");
    }
    return [line(5, queuedTransfer)];
  });
  mockApp({ listActiveTransfers });
  const { queryClient, router } = await renderApp("/transfers?tab=queued");

  expect(await screen.findByText(/1 from flac-a/)).toBeTruthy();
  expect(router.currentRoute.value.query).toEqual({ tab: "queued" });

  const callsBefore = listActiveTransfers.mock.calls.length;
  refuseDetails = true;
  await queryClient.invalidateQueries({ queryKey: transfersDetailsKey });

  await waitFor(() => {
    expect(listActiveTransfers.mock.calls.length).toBeGreaterThan(callsBefore);
  });
  expect(screen.getByText(/1 from flac-a/)).toBeTruthy();
  expect(screen.queryByText("Could not load transfers")).toBeNull();
});

it("keeps the empty state when a later details refetch fails", async () => {
  let refuseDetails = false;
  const listActiveTransfers = vi.fn((): ActiveTransferLineDto[] | Promise<ActiveTransferLineDto[]> => {
    if (refuseDetails) {
      return refuse("store busy");
    }
    return [];
  });
  mockApp({ listActiveTransfers });
  const { queryClient } = await renderApp("/transfers");

  expect(await screen.findByRole("heading", { name: "Nothing downloading" })).toBeTruthy();

  refuseDetails = true;
  await queryClient.invalidateQueries({ queryKey: transfersDetailsKey });
  await nextTick();

  expect(queryClient.getQueryState(transfersDetailsKey)?.status).toBe("error");
  expect(screen.getByRole("heading", { name: "Nothing downloading" })).toBeTruthy();
  expect(screen.queryByText("Could not load transfers")).toBeNull();
});

it("says the store did not answer only when the first list never arrives", async () => {
  mockApp({ listActiveTransfers: () => refuse("store busy") });
  await renderApp("/transfers");

  expect(await screen.findByRole("heading", { name: "Could not load transfers" })).toBeTruthy();
  expect(screen.getByText("The app's store did not answer.")).toBeTruthy();
});
