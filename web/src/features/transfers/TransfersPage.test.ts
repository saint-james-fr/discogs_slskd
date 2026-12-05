import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, onboarded, page, renderApp, row } from "@/app/testing";
import type { ActiveTransferDto, ReleaseView } from "@/shared/ipc";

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

const releaseView = (id: number, transfers: ActiveTransferDto[] = [queuedTransfer]): ReleaseView => ({
  release: row({ id, status: "transferring", filed: 1, wanted: 3 }),
  genres: [],
  styles: [],
  label: null,
  catalogNumber: null,
  format: null,
  coverUrl: null,
  discogsUrl: null,
  libraryFolder: null,
  tracks: [],
  candidates: [],
  plan: { picks: [], leftOut: [], totalBytes: 0 },
  lastSearch: null,
  activeTransfers: transfers,
  timeline: [],
  primary: { kind: "cancel", label: "Cancel downloads" },
  failures: [],
});

it("lists the files moving first", async () => {
  const rows = [row({ id: 5, status: "transferring" })];
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => page(rows, rows.length),
    getRelease: ({ releaseId }) => releaseView(releaseId, [downloadingTransfer]),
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
  const rows = [row({ id: 5, status: "transferring" }), row({ id: 6, status: "transferring" })];
  mockApp({
    listReleases: () => page(rows, rows.length),
    getRelease: ({ releaseId }) =>
      releaseView(releaseId, releaseId === 5 ? [queuedTransfer] : [downloadingTransfer]),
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
  const list = within(await screen.findByRole("list"));
  expect(list.queryByText(/1 from flac-a/)).toBeTruthy();
  expect(list.queryByText(/2 from flac-b/)).toBeNull();
});

it("gives each empty tab its own words", async () => {
  mockApp({ listReleases: () => page([]) });
  const { router } = await renderApp("/transfers");

  expect(await screen.findByRole("heading", { name: "Nothing downloading" })).toBeTruthy();
  await router.push("/transfers?tab=queued");
  expect(await screen.findByRole("heading", { name: "Nothing queued at a peer" })).toBeTruthy();
});

it("cancels one file without touching the rest of the release", async () => {
  const cancelTransfer = vi.fn(() => null);
  const rows = [row({ id: 5, status: "transferring" })];
  mockApp({
    listReleases: () => page(rows, rows.length),
    getRelease: ({ releaseId }) => releaseView(releaseId, [downloadingTransfer]),
    cancelTransfer,
  });
  await renderApp("/transfers");

  await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));

  expect(cancelTransfer).toHaveBeenCalledWith({ releaseId: 5, position: "2" });
});
