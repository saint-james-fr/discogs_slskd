import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, onboarded, renderApp } from "@/app/testing";

const renameReport = (overrides: Record<string, unknown> = {}) => ({
  wouldMove: 3,
  alreadyNamed: 10,
  examples: ["/lib/Album/messy name.flac"],
  moved: 0,
  failed: [],
  ...overrides,
});

it("reads the library before changing anything", async () => {
  const findDuplicates = vi.fn(() => [{ title: "Paper Girl", release: 1, copies: 2 }]);
  const retagAndRename = vi.fn(() => renameReport());
  mockApp({ getSettings: () => onboarded, findDuplicates, retagAndRename });
  await renderApp("/settings");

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
  await renderApp("/settings");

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
  await renderApp("/settings");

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
  await renderApp("/settings");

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
  mockApp({ getSettings: () => onboarded, saveAutoScope });
  await renderApp("/settings");

  expect(await screen.findByText("Every release in the collection.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Edit the filter" }));

  await userEvent.type(screen.getByRole("textbox", { name: "Genre" }), "Electronic");
  expect(saveAutoScope).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Save filter" }));
  expect(saveAutoScope).toHaveBeenCalledWith({
    scope: expect.objectContaining({ genre: "Electronic" }) as never,
  });
});

it("orders its sections the way the Electron page does, connections first", async () => {
  mockApp({ getSettings: () => onboarded });
  await renderApp("/settings");

  const page = await screen.findByRole("region", { name: "Settings" });
  // Connections reads its table once, so wait for it before reading the page's headings.
  await within(page).findByRole("region", { name: "Connections" });
  const headings = within(page)
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent.trim());

  // The draft's order (docs/research/drafts/07-settings.html): what the app is connected to, the collection, how hard
  // it tries, what counts as good, then where files go. The danger zone closes the page.
  const order = ["Connections", "Discogs", "Soulseek", "Hunting rules", "Quality"];
  const positions = order.map((title) => headings.indexOf(title));
  expect(
    positions.every((at) => at >= 0),
    `missing a section: ${headings.join(", ")}`,
  ).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(headings.at(-1)).toBe("Danger zone");
});

it("keeps quality apart from the automation switches", async () => {
  mockApp({ getSettings: () => onboarded });
  await renderApp("/settings");

  const quality = await screen.findByRole("region", { name: "Quality" });
  expect(within(quality).getByRole("combobox", { name: "Lowest quality to download" })).toBeTruthy();
  // A stage switch is a hunting rule, not a quality setting: the two sections the draft keeps apart stay apart.
  expect(within(quality).queryByRole("switch")).toBeNull();

  const hunting = screen.getByRole("region", { name: "Hunting rules" });
  expect(within(hunting).getByRole("switch", { name: /Search for wanted releases/ })).toBeTruthy();
});
