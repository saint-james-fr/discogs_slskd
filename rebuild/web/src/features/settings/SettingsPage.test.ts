import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, onboarded, renderApp } from "@/app/testing";
import { pickSavePath } from "@/shared/ipc/native";
import type { EnrichReportDto } from "@/shared/ipc";

vi.mock("@/shared/ipc/native", () => ({
  openInBrowser: vi.fn(),
  pickFolder: vi.fn(),
  pickSavePath: vi.fn(),
}));

it("repaints the store after the user moved the library folder", async () => {
  const repointPreview = vi.fn(() => 42);
  const repointLibraryRoot = vi.fn(() => 42);
  mockApp({ getSettings: () => onboarded, repointPreview, repointLibraryRoot });
  await renderApp("/settings?section=folders");

  // The count comes before the button, so a typo in the old root is caught while typing.
  await userEvent.type(await screen.findByRole("textbox", { name: "Old root" }), "/old/lib");
  expect(await screen.findByText(/42 filed paths start with that root/)).toBeTruthy();
  expect(repointPreview).toHaveBeenLastCalledWith({ from: "/old/lib" });

  await userEvent.type(screen.getByRole("textbox", { name: "New root" }), "/new/lib");
  await userEvent.click(screen.getByRole("button", { name: "Repoint" }));

  expect(repointLibraryRoot).toHaveBeenCalledWith({ from: "/old/lib", to: "/new/lib" });
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/Rewrote 42/)).toBeTruthy();
  });
});

it("offers one section at a time from a vertical subnav, with Advanced marked off", async () => {
  mockApp({ getSettings: () => onboarded });
  await renderApp("/settings");

  const nav = await screen.findByRole("navigation", { name: "Settings sections" });
  const items = within(nav).getAllByRole("button");

  // The draft's order (docs/research/drafts/07-settings.html): what the app is connected to, the collection, how hard
  // it tries, what counts as good, where files go, then the two that can break things under `Advanced`.
  expect(items.map((item) => item.textContent.trim())).toEqual([
    "Connections",
    "Discogs",
    "Soulseek",
    "Hunting rules",
    "Quality",
    "Folders",
    "Library tools",
    "Jobs",
    "Diagnostics",
    "Danger zone",
  ]);
  expect(within(nav).getByText("Advanced")).toBeTruthy();
  expect(items[0]?.getAttribute("aria-current")).toBe("page");

  // One section visible, not a stack: the whole point compared with the reference's wrapped tab rows.
  const settings = screen.getByRole("region", { name: "Settings" });
  await within(settings).findByRole("region", { name: "Connections" });
  expect(within(settings).getAllByRole("heading", { level: 2 })).toHaveLength(1);

  const qualityTab = within(nav).getByRole("button", { name: "Quality" });
  await userEvent.click(qualityTab);
  expect(await screen.findByRole("region", { name: "Quality" })).toBeTruthy();
  expect(within(settings).queryByRole("region", { name: "Connections" })).toBeNull();
});

it("puts Diagnostics inside settings rather than in the rail", async () => {
  mockApp({ getSettings: () => onboarded });
  const { router } = await renderApp("/settings?section=diagnostics");

  // The address the old rail link used still lands on the section, so a bookmark is not a dead end.
  expect(await screen.findByRole("region", { name: "Diagnostics" })).toBeTruthy();
  const nav = screen.getByRole("navigation", { name: "Settings sections" });
  expect(within(nav).getByRole("button", { name: "Diagnostics" }).getAttribute("aria-current")).toBe("page");
  expect(router.currentRoute.value.name).toBe("settings");
});

it("keeps quality apart from the automation switches", async () => {
  mockApp({ getSettings: () => onboarded });
  const { router } = await renderApp("/settings?section=quality");

  const quality = await screen.findByRole("region", { name: "Quality" });
  expect(within(quality).getByRole("combobox", { name: "Lowest quality to download" })).toBeTruthy();
  // A stage switch is a hunting rule, not a quality setting: the two sections the draft keeps apart stay apart.
  expect(within(quality).queryByRole("switch")).toBeNull();

  await router.push("/settings?section=hunting");
  const hunting = await screen.findByRole("region", { name: "Hunting rules" });
  expect(within(hunting).getByRole("switch", { name: /Download the best match/ })).toBeTruthy();
  // Auto search lives on the Auto page now, so it is not one of the hunting rules.
  expect(within(hunting).queryByRole("switch", { name: /Search for wanted releases/ })).toBeNull();
});

it("writes a report before anything is retagged or deleted", async () => {
  const enrichLibrary = vi.fn(() => ({
    releases: 2,
    tagChanges: 9,
    deletions: 4,
    reportPath: "/data/library-cleanup-report.md",
    jsonPath: "/data/library-cleanup-report.json",
    tagged: 0,
    deleted: 0,
    canceled: false,
    failed: [],
  }));
  mockApp({ getSettings: () => onboarded, enrichLibrary });
  await renderApp("/settings?section=tools");

  await userEvent.click(await screen.findByRole("button", { name: "Write the report" }));

  expect(enrichLibrary).toHaveBeenCalledWith({ apply: false });
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/2 releases, 9 tag changes, 4 files to delete/)).toBeTruthy();
  });
  // The path is shown so the user knows what to open.
  expect(screen.getByText(/Report: \/data\/library-cleanup-report\.md/)).toBeTruthy();
});

it("says what it is doing while the pass runs, then where the report landed", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const enrichLibrary = vi.fn(async (): Promise<EnrichReportDto> => {
    await gate;
    return {
      releases: 2,
      tagChanges: 9,
      deletions: 4,
      reportPath: "/data/library-cleanup-report.md",
      jsonPath: "/data/library-cleanup-report.json",
      tagged: 0,
      deleted: 0,
      canceled: false,
      failed: [],
    };
  });
  mockApp({ getSettings: () => onboarded, enrichLibrary });
  await renderApp("/settings?section=tools");

  // The pass is one call that can take minutes: it must look alive, and say what it is doing.
  await userEvent.click(await screen.findByRole("button", { name: "Write the report" }));
  expect(await screen.findByRole("progressbar", { name: "Reading the library" })).toBeTruthy();
  expect(screen.getByText(/A big library takes a few minutes/)).toBeTruthy();

  release();
  expect(await screen.findByText(/Report: \/data\/library-cleanup-report\.md/)).toBeTruthy();
});

it("lists past reports, saves one where the user chooses, and clears them all", async () => {
  const listLibraryReports = vi.fn(() => [
    {
      id: "cleanup-1798761600000",
      kind: "cleanup",
      at: 1798761600000,
      markdown: "/data/reports/cleanup-1798761600000.md",
      json: "/data/reports/cleanup-1798761600000.json",
      markdownBytes: 12_000,
      jsonBytes: 34_000,
    },
    {
      id: "health-1798765200000",
      kind: "health",
      at: 1798765200000,
      markdown: "/data/reports/health-1798765200000.md",
      json: "/data/reports/health-1798765200000.json",
      markdownBytes: 2_000,
      jsonBytes: 5_000,
    },
  ]);
  const saveReportCopy = vi.fn(() => "/Users/me/report.md");
  const clearLibraryReports = vi.fn(() => 1);
  vi.mocked(pickSavePath).mockResolvedValue("/Users/me/report.md");
  mockApp({ getSettings: () => onboarded, listLibraryReports, saveReportCopy, clearLibraryReports });
  await renderApp("/settings?section=tools");

  // Both tools share the list, and each row says which one it came from, with its size.
  expect(await screen.findByText(/12 KB markdown · 33 KB JSON/)).toBeTruthy();
  expect(screen.getByText(/Health ·/)).toBeTruthy();
  expect(screen.getByText(/Cleanup ·/)).toBeTruthy();

  // Both rows carry the pair of buttons; the first is the newest run.
  const markdownButtons = await screen.findAllByRole("button", { name: "Markdown" });
  const newest = markdownButtons[0];
  if (newest === undefined) {
    throw new Error("the list has a row");
  }
  await userEvent.click(newest);
  expect(saveReportCopy).toHaveBeenCalledWith({
    id: "cleanup-1798761600000",
    format: "md",
    destination: "/Users/me/report.md",
  });
  expect(await screen.findByText(/Saved to \/Users\/me\/report\.md/)).toBeTruthy();

  vi.spyOn(window, "confirm").mockReturnValue(true);
  await userEvent.click(screen.getByRole("button", { name: "Clear all" }));
  expect(clearLibraryReports).toHaveBeenCalled();
  expect(await screen.findByText(/Cleared 1 report/)).toBeTruthy();
});

it("stops the pass on request and says nothing was written", async () => {
  let release: (value: EnrichReportDto) => void = () => {};
  const enrichLibrary = vi.fn(
    () =>
      new Promise<EnrichReportDto>((resolve) => {
        release = resolve;
      }),
  );
  const cancelCleanup = vi.fn(() => undefined);
  mockApp({ getSettings: () => onboarded, enrichLibrary, cancelCleanup });
  await renderApp("/settings?section=tools");

  await userEvent.click(await screen.findByRole("button", { name: "Write the report" }));
  await userEvent.click(await screen.findByRole("button", { name: "Stop" }));
  expect(cancelCleanup).toHaveBeenCalled();

  release({
    releases: 0,
    tagChanges: 0,
    deletions: 0,
    reportPath: "",
    jsonPath: "",
    tagged: 0,
    deleted: 0,
    canceled: true,
    failed: [],
  });
  expect(await screen.findByText(/Stopped before the end/)).toBeTruthy();
  expect(screen.queryByText(/Report:/)).toBeNull();
});

it("names what applying will do, using the report's own numbers", async () => {
  const enrichLibrary = vi.fn(() => ({
    releases: 2,
    tagChanges: 9,
    deletions: 4,
    reportPath: "/data/library-cleanup-report.md",
    jsonPath: "/data/library-cleanup-report.json",
    tagged: 0,
    deleted: 0,
    canceled: false,
    failed: [],
  }));
  mockApp({ getSettings: () => onboarded, enrichLibrary });
  await renderApp("/settings?section=tools");

  // Before a report, the action says what it does; after one, it says exactly what it will do.
  expect(await screen.findByRole("button", { name: "Retag and delete copies" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Write the report" }));
  expect(await screen.findByRole("button", { name: "Retag 9 files and delete 4 copies" })).toBeTruthy();
});

it("says what it actually did once the pass runs", async () => {
  const enrichLibrary = vi.fn(() => ({
    releases: 2,
    tagChanges: 9,
    deletions: 4,
    reportPath: "/data/library-cleanup-report.md",
    jsonPath: "/data/library-cleanup-report.json",
    tagged: 9,
    deleted: 4,
    canceled: false,
    failed: [],
  }));
  mockApp({ getSettings: () => onboarded, enrichLibrary });
  await renderApp("/settings?section=tools");

  vi.spyOn(window, "confirm").mockReturnValue(true);
  const cleanup = await screen.findByRole("button", { name: "Retag and delete copies" });
  // It deletes lower-quality duplicate copies, so it must read as destructive.
  expect(cleanup.getAttribute("data-variant")).toBe("danger");
  await userEvent.click(cleanup);

  expect(enrichLibrary).toHaveBeenCalledWith({ apply: true });
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/Retagged 9 files, deleted 4 copies, 0 failed/)).toBeTruthy();
  });
});
