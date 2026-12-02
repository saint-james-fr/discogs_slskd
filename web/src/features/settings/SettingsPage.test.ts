import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, onboarded, renderApp } from "@/app/testing";
import { pickSavePath } from "@/shared/ipc/native";
vi.mock("@/shared/ipc/native", () => ({
  openInBrowser: vi.fn(),
  pickFolder: vi.fn(),
  pickSavePath: vi.fn(),
}));

it("rewrites filed paths when the library folder path changes on save", async () => {
  const previous = onboarded.folders?.library ?? "/library";
  const next = "/Volumes/Music/library";
  const folders = onboarded.folders ?? {
    downloads: "/music/downloads",
    incomplete: "/music/incomplete",
    library: previous,
  };
  const saveFolders = vi.fn(() => ({
    ...onboarded,
    folders: { ...folders, library: next },
  }));
  const repointLibraryRoot = vi.fn(() => 42);
  mockApp({ getSettings: () => onboarded, saveFolders, repointLibraryRoot });
  await renderApp("/settings?section=folders");

  const library = await screen.findByRole("textbox", { name: "Library" });
  await userEvent.clear(library);
  await userEvent.type(library, next);
  await userEvent.click(screen.getByRole("button", { name: "Save folders" }));

  await waitFor(() => {
    expect(saveFolders).toHaveBeenCalled();
  });
  expect(repointLibraryRoot).toHaveBeenCalledWith({ from: previous, to: next });
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/Rewrote 42 filed paths/)).toBeTruthy();
  });
  expect(screen.queryByRole("heading", { name: "Library moved?" })).toBeNull();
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
    "Scan reports",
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

it("links to Maintenance for scans and bulk apply", async () => {
  mockApp({ getSettings: () => onboarded });
  await renderApp("/settings?section=tools");

  const open = await screen.findByRole("link", { name: /Open Maintenance/i });
  expect(open.getAttribute("href")).toContain("maintenance");
});

it("lists past maintenance reports, saves one where the user chooses, and clears them all", async () => {
  const listLibraryReports = vi.fn(() => [
    {
      id: "maintenance-1798761600000",
      kind: "maintenance",
      at: 1798761600000,
      markdown: "/data/reports/maintenance-1798761600000.md",
      json: "/data/reports/maintenance-1798761600000.json",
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

  expect(await screen.findByText(/12 KB markdown · 33 KB JSON/)).toBeTruthy();
  expect(screen.getByText(/Maintenance ·/)).toBeTruthy();
  expect(screen.queryByText(/Health ·/)).toBeNull();

  await userEvent.click(await screen.findByRole("button", { name: "Markdown" }));
  expect(saveReportCopy).toHaveBeenCalledWith({
    id: "maintenance-1798761600000",
    format: "md",
    destination: "/Users/me/report.md",
  });
  expect(await screen.findByText(/Saved to \/Users\/me\/report\.md/)).toBeTruthy();

  vi.spyOn(window, "confirm").mockReturnValue(true);
  const clearAll = screen.getByRole("button", { name: "Clear all" });
  expect(clearAll.getAttribute("data-variant")).toBe("danger");
  await userEvent.click(clearAll);
  expect(clearLibraryReports).toHaveBeenCalled();
  expect(await screen.findByText(/Cleared 1 report/)).toBeTruthy();
});
