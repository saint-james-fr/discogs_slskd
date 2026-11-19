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
  bytesPerSecond: null,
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

it("lists what the app is retrying, with the attempt and the next try", async () => {
  const now = Date.now();
  mockApp({
    getHandling: () => [
      {
        release: 7,
        artist: "Broadcast",
        title: "Tender Buttons",
        track: "A2",
        attempts: 2,
        nextTryAt: now + 25 * 60_000,
      },
    ],
  });
  await renderApp("/transfers");

  const section = await screen.findByRole("list", { name: "Handling" });
  expect(section.textContent).toContain("Broadcast — Tender Buttons");
  expect(section.textContent).toContain("A2");
  expect(section.textContent).toContain("Attempt 2 of 5");
  expect(screen.getByRole("button", { name: "Try now" })).toBeTruthy();
});

it("says the handling list is empty rather than leaving a gap", async () => {
  mockApp({ getHandling: () => [] });
  await renderApp("/transfers");

  expect(await screen.findByText(/Nothing is being retried/)).toBeTruthy();
});
