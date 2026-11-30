import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, renderApp } from "@/app/testing";
import type { StatisticsView } from "@/shared/ipc";

const stats = (overrides: Partial<StatisticsView> = {}): StatisticsView => ({
  accounting: {
    inLibrary: 998,
    notHunted: 400,
    searchedNoMatch: 100,
    waitingOnYou: 197,
    working: 0,
    total: 1695,
  },
  funnel: [
    { status: "complete", count: 998 },
    { status: "not_hunted", count: 400 },
  ],
  byScope: [{ scope: "collection", count: 1695 }],
  filedTracks: 12_345,
  failedTransfers: 3,
  searched: 1_295,
  genres: [{ genre: "Electronic", inLibrary: 300, total: 500 }],
  enrichment: { total: 1695, withGenres: 1500, withCover: 1600, withDiscogs: 1695 },
  failures: [{ reason: "peer_offline", releases: 2 }],
  ...overrides,
});

it("shows where every release is, with the buckets adding up", async () => {
  mockApp({ getStatistics: (): StatisticsView => stats() });
  await renderApp("/statistics");

  const buckets = await screen.findByRole("list", { name: "Where every release is" });
  const rows = within(buckets).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("In library"),
    expect.stringContaining("Never hunted"),
    expect.stringContaining("Working"),
    expect.stringContaining("No source"),
    expect.stringContaining("Waiting on you"),
  ]);
  // 998 of 1695 is 59%.
  expect(rows[0]?.textContent).toContain("59%");
  expect(screen.getByText(/1,695 releases in all/)).toBeTruthy();
  expect(screen.getByText(/12,345 tracks filed/)).toBeTruthy();
  expect(screen.getByText(/3 downloads have failed/)).toBeTruthy();
});

it("names each status in the funnel the way the library does", async () => {
  mockApp({ getStatistics: (): StatisticsView => stats() });
  await renderApp("/statistics");

  const funnel = await screen.findByRole("list", { name: "By status" });
  const rows = within(funnel).getAllByRole("listitem");
  expect(rows[0]?.textContent).toContain("Complete");
  expect(rows[1]?.textContent).toContain("Never hunted");
});

it("repairs the rollups from the failing check and says what changed", async () => {
  const repairRollups = vi.fn(() => ({ releases: 2, statuses: 1 }));
  mockApp({
    getDiagnostics: () => ({
      ok: false,
      checks: [
        {
          id: "rollup",
          name: "Track counts",
          detail: "2 releases disagree",
          hint: "Repairing recalculates them from each release's tracklist.",
          ok: false,
        },
      ],
    }),
    repairRollups,
  });
  await renderApp("/settings?section=diagnostics");

  await userEvent.click(await screen.findByRole("button", { name: "Repair rollups" }));

  expect(repairRollups).toHaveBeenCalled();
  expect(await screen.findByText("Repaired 2 releases — 1 changed status.")).toBeTruthy();
});

it("shows genre completion, enrichment coverage and failure reasons", async () => {
  mockApp({ getStatistics: (): StatisticsView => stats() });
  await renderApp("/statistics");

  const genres = await screen.findByRole("list", { name: "By genre" });
  const genre = within(genres).getAllByRole("listitem")[0];
  expect(genre?.textContent).toContain("Electronic");
  expect(genre?.textContent).toContain("60% of 500");

  const enrichment = screen.getByRole("list", { name: "Discogs enrichment" });
  expect(within(enrichment).getByText("Genres and styles")).toBeTruthy();
  expect(within(enrichment).getByText("Cover art")).toBeTruthy();
  // 1600 of 1695 is 94%.
  expect(within(enrichment).getByText("94%")).toBeTruthy();

  const failures = screen.getByRole("list", { name: "Failed downloads" });
  expect(within(failures).getByText("Peer offline")).toBeTruthy();
});

it("an empty library has nothing to divide by", async () => {
  const empty = stats({
    accounting: {
      inLibrary: 0,
      notHunted: 0,
      searchedNoMatch: 0,
      waitingOnYou: 0,
      working: 0,
      total: 0,
    },
  });
  mockApp({ getStatistics: (): StatisticsView => empty });
  await renderApp("/statistics");

  const buckets = await screen.findByRole("list", { name: "Where every release is" });
  expect(within(buckets).getAllByRole("listitem")[0]?.textContent).toContain("0%");
});

it("lists the doctor's checks and saves a bundle", async () => {
  const writeDiagnostics = vi.fn(() => "/tmp/data/diagnostics.txt");
  mockApp({
    getDiagnostics: () => ({
      ok: false,
      checks: [
        {
          id: "rollup",
          name: "Track counts",
          detail: "2 releases disagree",
          hint: "Repairing recalculates them from each release's tracklist.",
          ok: false,
        },
        {
          id: "job-payloads",
          name: "Job payloads",
          detail: "0 jobs failed",
          hint: "A payload that cannot be decoded is a version mismatch.",
          ok: true,
        },
      ],
    }),
    writeDiagnostics,
  });
  await renderApp("/settings?section=diagnostics");

  // The verdict counts the failing checks instead of hinting at them.
  expect(await screen.findByText("1 failing")).toBeTruthy();
  const checks = await screen.findByRole("list", { name: "Checks" });
  expect(within(checks).getAllByRole("listitem")).toHaveLength(2);
  expect(checks.textContent).toContain("2 releases disagree");

  // A failing check explains itself instead of leaving a dead end.
  expect(checks.textContent).toContain("Repairing recalculates");
  expect(screen.getByRole("button", { name: "Repair rollups" })).toBeTruthy();
  // Connections live here too, not only in their own Settings section.
  expect(await screen.findByRole("heading", { name: "Connections" })).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Save a bundle" }));
  expect(writeDiagnostics).toHaveBeenCalled();
  expect(await screen.findByText(/Saved to/)).toBeTruthy();
});

it("says a healthy store passes every check", async () => {
  mockApp({
    getDiagnostics: () => ({
      ok: true,
      checks: [
        {
          id: "rollup",
          name: "Track counts",
          detail: "0 releases disagree",
          hint: "Repairing recalculates them from each release's tracklist.",
          ok: true,
        },
      ],
    }),
  });
  await renderApp("/settings?section=diagnostics");

  expect(await screen.findByText("All pass")).toBeTruthy();
});

it("shows what the app is doing right now, then what it has been doing", async () => {
  mockApp({
    getLive: () => ({
      activity: {
        searching: 1,
        waiting: 12,
        downloading: 2,
        queuedAtPeer: 3,
        stoppedLastHour: 0,
        peersSkipped: 1,
      },
      slots: [{ release: 7, artist: "Broadcast", title: "Tender Buttons", track: null }],
      entries: [
        {
          at: "1709296496000",
          release: 7,
          artist: "Broadcast",
          title: "Tender Buttons",
          area: "download",
          level: "warn",
          text: "Track 1 moved from a to b",
        },
      ],
    }),
  });
  await renderApp("/settings?section=diagnostics");

  const live = await screen.findByRole("region", { name: "Right now" });
  // The counters arrive with the query, so wait for the line rather than reading the first render.
  await waitFor(() => {
    expect(live.textContent).toContain("1 searching");
  });
  expect(live.textContent).toContain("12 waiting for a slot");
  expect(live.textContent).not.toContain("0 stopped in the last hour");

  // The search slot names the release it is searching. Scoped to the slot list, since the same release also appears
  // in the feed below.
  const slots = within(live).getByRole("list", { name: "Searching now" });
  expect(slots.textContent).toContain("Broadcast — Tender Buttons");

  // And the feed shows the event with its level and area.
  const feed = within(live).getByRole("list", { name: "What happened" });
  const row = within(feed).getAllByRole("listitem")[0];
  expect(row?.textContent).toContain("Track 1 moved from a to b");
  expect(row?.textContent).toContain("warn");
  expect(row?.textContent).toContain("download");
});

it("says nothing is running rather than showing zeroes", async () => {
  mockApp();
  await renderApp("/settings?section=diagnostics");

  const live = await screen.findByRole("region", { name: "Right now" });
  expect(within(live).getByText("Nothing is running.")).toBeTruthy();
});
