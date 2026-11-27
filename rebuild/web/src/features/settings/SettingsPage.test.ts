import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, onboarded, page, renderApp } from "@/app/testing";
import type { DuplicateDto } from "@/shared/ipc";

const renameReport = (overrides: Record<string, unknown> = {}) => ({
  wouldMove: 3,
  alreadyNamed: 10,
  examples: ["/lib/Album/messy name.flac"],
  moved: 0,
  failed: [],
  ...overrides,
});

it("reads the library before changing anything", async () => {
  const findDuplicates = vi.fn((): DuplicateDto[] => [
    { title: "Paper Girl", release: 1, copies: 2, creditedVariant: false },
  ]);
  const retagAndRename = vi.fn(() => renameReport());
  mockApp({ getSettings: () => onboarded, findDuplicates, retagAndRename });
  await renderApp("/settings?section=tools");

  // Nothing runs until asked: the page is a set of actions, not a pass.
  expect(findDuplicates).not.toHaveBeenCalled();
  expect(retagAndRename).not.toHaveBeenCalled();

  await userEvent.click(await screen.findByRole("button", { name: "Find duplicates" }));
  const found = await screen.findByRole("list", { name: "Duplicate copies" });
  expect(within(found).getByText("Paper Girl")).toBeTruthy();
  expect(found.textContent).toContain("2 copies");
});

it("offers a dry run before renaming, and says what it would do", async () => {
  const retagAndRename = vi.fn(() => renameReport());
  mockApp({ getSettings: () => onboarded, retagAndRename });
  await renderApp("/settings?section=tools");

  await userEvent.click(await screen.findByRole("button", { name: "Dry run" }));

  expect(retagAndRename).toHaveBeenCalledWith({ apply: false });
  // The shell's rail also has a status line, so read the page's own.
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/3 files would be renamed/)).toBeTruthy();
  });
  expect(screen.getByText("/lib/Album/messy name.flac")).toBeTruthy();
});

it("renames only when the user asks for it", async () => {
  const retagAndRename = vi.fn(() => renameReport({ moved: 3 }));
  mockApp({ getSettings: () => onboarded, retagAndRename });
  await renderApp("/settings?section=tools");

  await userEvent.click(await screen.findByRole("button", { name: /Rename/ }));

  expect(retagAndRename).toHaveBeenCalledWith({ apply: true });
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/Moved 3/)).toBeTruthy();
  });
});

it("repaints the store after the user moved the library folder", async () => {
  const repointLibraryRoot = vi.fn(() => 42);
  mockApp({ getSettings: () => onboarded, repointLibraryRoot });
  await renderApp("/settings?section=tools");

  await userEvent.type(await screen.findByRole("textbox", { name: "Old root" }), "/old/lib");
  await userEvent.type(screen.getByRole("textbox", { name: "New root" }), "/new/lib");
  await userEvent.click(screen.getByRole("button", { name: "Repoint" }));

  expect(repointLibraryRoot).toHaveBeenCalledWith({ from: "/old/lib", to: "/new/lib" });
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/Rewrote 42/)).toBeTruthy();
  });
});

it("edits the auto scope on a copy, and saves only when asked", async () => {
  const saveAutoScope = vi.fn(() => onboarded);
  mockApp({
    getSettings: () => onboarded,
    saveAutoScope,
    listReleases: () => ({
      ...page([]),
      facets: {
        scopes: [],
        statuses: [],
        genres: [{ value: "Electronic", count: 1 }],
        styles: [{ value: "House", count: 1 }],
        decades: [],
      },
    }),
  });
  await renderApp("/settings?section=scope");

  expect(await screen.findByText("Every release in the collection.")).toBeTruthy();
  // The fields are on screen; there is no edit step to reveal them.
  await userEvent.click(await screen.findByRole("combobox", { name: "Genre" }));
  await userEvent.click(screen.getByRole("option", { name: /Electronic/ }));
  expect(saveAutoScope).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Save filter" }));
  expect(saveAutoScope).toHaveBeenCalledWith({
    scope: expect.objectContaining({ genres: ["Electronic"] }) as never,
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
    "Auto scope",
    "Library tools",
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
  expect(within(hunting).getByRole("switch", { name: /Search for wanted releases/ })).toBeTruthy();
});

it("writes a report before anything is retagged or deleted", async () => {
  const enrichLibrary = vi.fn(() => ({
    releases: 2,
    tagChanges: 9,
    deletions: 4,
    reportPath: "/data/library-cleanup-report.md",
    renameLogPath: "/data/library-renames.tsv",
    tagged: 0,
    deleted: 0,
    moved: 0,
    missingOnDisk: [],
    failed: [],
  }));
  mockApp({ getSettings: () => onboarded, enrichLibrary });
  await renderApp("/settings?section=tools");

  await userEvent.click(await screen.findByRole("button", { name: "Write the report" }));

  expect(enrichLibrary).toHaveBeenCalledWith({ apply: false, rename: false });
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/2 releases, 9 tag changes, 4 files to delete/)).toBeTruthy();
  });
  // The path is shown so the user knows what to open.
  expect(screen.getByText("/data/library-cleanup-report.md")).toBeTruthy();
});

it("says what it actually did once the pass runs", async () => {
  const enrichLibrary = vi.fn(() => ({
    releases: 2,
    tagChanges: 9,
    deletions: 4,
    reportPath: "/data/library-cleanup-report.md",
    renameLogPath: "/data/library-renames.tsv",
    tagged: 9,
    deleted: 4,
    moved: 0,
    missingOnDisk: [],
    failed: [],
  }));
  mockApp({ getSettings: () => onboarded, enrichLibrary });
  await renderApp("/settings?section=tools");

  await userEvent.click(await screen.findByRole("button", { name: "Retag and clean up" }));

  expect(enrichLibrary).toHaveBeenCalledWith({ apply: true, rename: false });
  const page = screen.getByRole("region", { name: "Settings" });
  await waitFor(() => {
    expect(within(page).getByText(/Retagged 9, renamed 0, deleted 4, 0 failed/)).toBeTruthy();
  });
});

it("does not rename unless the box is ticked, because a rename moves a path", async () => {
  const enrichLibrary = vi.fn(() => ({
    releases: 1,
    tagChanges: 3,
    deletions: 0,
    reportPath: "/data/r.md",
    renameLogPath: "/data/r.tsv",
    tagged: 3,
    deleted: 0,
    moved: 0,
    missingOnDisk: [],
    failed: [],
  }));
  mockApp({ getSettings: () => onboarded, enrichLibrary });
  await renderApp("/settings?section=tools");

  // Default: off.
  await userEvent.click(await screen.findByRole("button", { name: "Retag and clean up" }));
  expect(enrichLibrary).toHaveBeenLastCalledWith({ apply: true, rename: false });

  // Ticked: on.
  await userEvent.click(screen.getByRole("checkbox", { name: "Also rename files to their Discogs title" }));
  await userEvent.click(screen.getByRole("button", { name: "Retag and clean up" }));
  expect(enrichLibrary).toHaveBeenLastCalledWith({ apply: true, rename: true });
});

it("files a file the folder holds for a missing track", async () => {
  const enrichLibrary = vi.fn(() => ({
    releases: 1,
    tagChanges: 0,
    deletions: 0,
    reportPath: "/data/library-cleanup-report.md",
    renameLogPath: "/data/library-renames.tsv",
    tagged: 0,
    deleted: 0,
    moved: 0,
    missingOnDisk: [{ release: 7, position: "A2", title: "Two", path: "/lib/G - H/02 Two.flac" }],
    failed: [],
  }));
  const fileLocalFile = vi.fn(() => null);
  mockApp({ getSettings: () => onboarded, enrichLibrary, fileLocalFile });
  await renderApp("/settings?section=tools");

  await userEvent.click(await screen.findByRole("button", { name: "Write the report" }));
  const list = await screen.findByRole("list", { name: "Files the folder holds for missing tracks" });
  expect(within(list).getByText("Two")).toBeTruthy();
  await userEvent.click(within(list).getByRole("button", { name: "File it" }));
  expect(fileLocalFile).toHaveBeenCalledWith({
    release: 7,
    position: "A2",
    path: "/lib/G - H/02 Two.flac",
  });
});
