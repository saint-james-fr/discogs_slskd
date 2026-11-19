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
};

const downloadingTransfer: ActiveTransferDto = {
  position: "2",
  peer: "flac-b",
  state: { kind: "in_progress", bytes: 4_000_000 },
  bytesPerSecond: 1_200_000,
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
  tracks: [],
  candidates: [],
  contested: false,
  comparison: [],
  lastSearch: null,
  activeTransfers: transfers,
  timeline: [],
});

it("lists active transfers for releases that are downloading", async () => {
  const rows = [row({ id: 5, status: "transferring" })];
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => page(rows, rows.length),
    getRelease: ({ releaseId }) => releaseView(releaseId),
  });
  vi.setSystemTime(new Date(1_700_000_000_000));
  await renderApp("/transfers");

  expect(await screen.findByRole("heading", { level: 1, name: "Transfers" })).toBeTruthy();
  expect(await screen.findByText(/1 from flac-a/)).toBeTruthy();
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
  // Active is the union, so it never loses a row the other two tabs would each show a part of. The counts are the
  // transfers, not the releases: two releases, one file queued and one moving.
  await waitFor(() => {
    expect(tabs().map((tab) => tab.textContent.replace(/\s+/g, ""))).toEqual([
      "Active2",
      "Queued1",
      "Downloading1",
    ]);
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

  expect(await screen.findByRole("heading", { name: "No active transfers" })).toBeTruthy();
  await router.push("/transfers?tab=queued");
  expect(await screen.findByRole("heading", { name: "Nothing queued at a peer" })).toBeTruthy();
});
