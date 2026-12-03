import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, renderApp } from "@/app/testing";
import { events, type JobGroupDto, type JobsView } from "@/shared/ipc";

const group = (overrides: Partial<JobGroupDto> = {}): JobGroupDto => ({
  state: "failed",
  severity: "error",
  kind: "request_transfers",
  origin: "auto",
  release: 7,
  releaseArtist: "Broadcast",
  releaseTitle: "Tender Buttons",
  count: 1,
  attempts: 2,
  maxAttempts: 5,
  lastError:
    "slskd sent something this app can't read: enqueue batch: missing field `id` at line 1 column 37",
  lastAttemptAt: 1_796_072_400_000,
  runAfter: 0,
  ...overrides,
});

const view = (groups: JobGroupDto[]): JobsView => {
  const sum = (state: string) =>
    groups.filter((entry) => entry.state === state).reduce((total, entry) => total + entry.count, 0);
  return {
    total: groups.reduce((total, entry) => total + entry.count, 0),
    failed: sum("failed"),
    running: sum("running"),
    queued: sum("queued"),
    groups,
  };
};

it("shows one row per problem, with the latest reason and the failing release named first", async () => {
  mockApp({
    getJobs: () =>
      view([
        group({ count: 95 }),
        group({
          kind: "track_search",
          count: 2,
          lastError: "No peer answered within the 30 s deadline.",
          lastAttemptAt: 1_796_072_000_000,
        }),
        group({
          state: "running",
          kind: "release_search",
          origin: "user",
          attempts: 1,
          lastError: null,
        }),
        group({
          state: "queued",
          kind: "discogs_sync",
          origin: "background",
          release: null,
          releaseArtist: null,
          releaseTitle: null,
          attempts: 0,
          lastError: null,
        }),
      ]),
  });
  await renderApp("/settings?section=jobs");

  // The concentration is the first thing read: many failures, one release.
  expect(await screen.findByText(/97 failed/)).toBeTruthy();
  expect(screen.getByText(/on 1 release/)).toBeTruthy();

  const jobs = await screen.findByRole("list", { name: "Jobs" });
  const rows = within(jobs).getAllByRole("listitem");
  expect(rows).toHaveLength(4);
  expect(rows[0]?.textContent).toContain("Request transfers");
  expect(rows[0]?.textContent).toContain("× 95");
  expect(rows[0]?.textContent).toContain("Latest reason");
  expect(rows[0]?.textContent).toContain("missing field `id`");
  expect(
    within(rows[0] as HTMLElement).getByRole("link", { name: "Broadcast — Tender Buttons" }),
  ).toBeTruthy();

  expect(rows[3]?.textContent).toContain("Not tied to a release");
  expect(rows[3]?.textContent).toContain("Not tried yet");
});

it("shows ten problems at a time and ten more on request", async () => {
  const many = Array.from({ length: 25 }, (_unused, index) =>
    group({ kind: `kind_${String(index + 1)}`, count: 1, lastAttemptAt: 1_796_000_000_000 + index }),
  );
  mockApp({ getJobs: () => view(many) });
  await renderApp("/settings?section=jobs");

  const jobs = await screen.findByRole("list", { name: "Jobs" });
  expect(within(jobs).getAllByRole("listitem")).toHaveLength(10);
  expect(screen.getByText("Showing 10 of 25 problems")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Show 10 more" }));
  expect(within(jobs).getAllByRole("listitem")).toHaveLength(20);

  await userEvent.click(screen.getByRole("button", { name: "Show 5 more" }));
  expect(within(jobs).getAllByRole("listitem")).toHaveLength(25);
  expect(screen.getByRole("button", { name: "Show fewer" })).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(within(jobs).getAllByRole("listitem")).toHaveLength(10);
});

it("filters by state and by words", async () => {
  mockApp({
    getJobs: () =>
      view([
        group(),
        group({
          state: "running",
          kind: "track_search",
          release: 11,
          releaseArtist: "Kerri Chandler",
          releaseTitle: "Bigga Mix",
          attempts: 1,
          lastError: null,
        }),
      ]),
  });
  await renderApp("/settings?section=jobs");

  const jobs = await screen.findByRole("list", { name: "Jobs" });
  expect(within(jobs).getAllByRole("listitem")).toHaveLength(2);

  await userEvent.click(screen.getByRole("radio", { name: /Running/ }));
  expect(within(jobs).getAllByRole("listitem")).toHaveLength(1);
  expect(jobs.textContent).toContain("Bigga Mix");

  await userEvent.click(screen.getByRole("radio", { name: /All/ }));
  await userEvent.type(screen.getByRole("searchbox", { name: "Filter jobs" }), "Kerri");
  expect(within(jobs).getAllByRole("listitem")).toHaveLength(1);
  expect(jobs.textContent).toContain("Kerri Chandler");
});

it("says when nothing matches and clears the filters", async () => {
  mockApp({ getJobs: () => view([group()]) });
  await renderApp("/settings?section=jobs");

  await screen.findByRole("list", { name: "Jobs" });
  await userEvent.type(await screen.findByRole("searchbox", { name: "Filter jobs" }), "nothing like this");

  expect(await screen.findByText("Nothing matches these filters")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(await screen.findByRole("list", { name: "Jobs" })).toBeTruthy();
});

it("has its own empty state", async () => {
  mockApp({ getJobs: () => view([]) });
  await renderApp("/settings?section=jobs");

  expect(await screen.findByRole("heading", { name: "No background work" })).toBeTruthy();
});

it("refreshes when a job starts or finishes, without polling", async () => {
  const getJobs = vi.fn(() => view([group()]));
  mockApp({ getJobs });
  await renderApp("/settings?section=jobs");
  await screen.findByRole("list", { name: "Jobs" });

  await events.notice.emit({ kind: "release_changed", release: 7 });

  await waitFor(() => {
    expect(getJobs.mock.calls.length).toBeGreaterThan(1);
  });
});

it("refetches from the Refresh button", async () => {
  const getJobs = vi.fn(() => view([group()]));
  mockApp({ getJobs });
  await renderApp("/settings?section=jobs");
  await screen.findByRole("list", { name: "Jobs" });

  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));

  await waitFor(() => {
    expect(getJobs.mock.calls.length).toBeGreaterThan(1);
  });
});

it("clears failed history only after confirmation", async () => {
  const clearFailedJobs = vi.fn(() => 3);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    mockApp({ getJobs: () => view([group({ count: 3 })]), clearFailedJobs });
    await renderApp("/settings?section=jobs");

    const clear = await screen.findByRole("button", { name: "Clear failed jobs" });
    await userEvent.click(clear);
    expect(clearFailedJobs).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await userEvent.click(clear);
    expect(clearFailedJobs).toHaveBeenCalled();
    expect(await screen.findByText("Cleared 3 failed jobs.")).toBeTruthy();
  } finally {
    confirm.mockRestore();
  }
});

it("keeps the error sentence readable and folds the raw request body behind a detail", async () => {
  mockApp({
    getJobs: () =>
      view([
        group({
          lastError:
            'slskd refused: the Id field must be a positive integer. Request body: {"username":"vinyl-keeper","files":[]}',
        }),
      ]),
  });
  await renderApp("/settings?section=jobs");

  const jobs = await screen.findByRole("list", { name: "Jobs" });
  expect(within(jobs).getByText("slskd refused: the Id field must be a positive integer.")).toBeTruthy();
  expect(within(jobs).getByText("Request details")).toBeTruthy();
  expect(jobs.textContent).toContain('"username":"vinyl-keeper"');
});

it("calls an expected hunt outcome a warning, not an error", async () => {
  mockApp({
    getJobs: () =>
      view([
        group({
          severity: "warning",
          count: 957,
          lastError: "no source can download the wanted tracks",
        }),
        group({ severity: "error", kind: "file_track", count: 2, lastError: "ffmpeg failed" }),
      ]),
  });
  await renderApp("/settings?section=jobs");

  const jobs = await screen.findByRole("list", { name: "Jobs" });
  expect(within(jobs).getByText("Warning")).toBeTruthy();
  expect(within(jobs).getByText("Error")).toBeTruthy();
  expect(screen.getByText(/expected hunt outcomes/)).toBeTruthy();
  expect(screen.getByText(/2 are errors/)).toBeTruthy();
});
