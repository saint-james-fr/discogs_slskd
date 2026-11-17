import { screen } from "@testing-library/vue";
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
};

const releaseView = (id: number): ReleaseView => ({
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
  activeTransfers: [queuedTransfer],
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
