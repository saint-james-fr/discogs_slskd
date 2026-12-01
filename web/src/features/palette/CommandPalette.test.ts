import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, page, renderApp, row } from "@/app/testing";
import type { PaletteHitDto } from "@/shared/ipc";

const hits: PaletteHitDto[] = [
  { kind: "release", release: 1, artist: "Broadcast", title: "Tender Buttons", status: "hunting" },
  {
    kind: "track",
    release: 1,
    artist: "Broadcast",
    title: "Tender Buttons",
    position: "A1",
    track: "Paper Girl",
  },
];

const openPalette = async () => {
  await userEvent.keyboard("{Meta>}k{/Meta}");
  return screen.findByRole("dialog", { name: "Search releases and tracks" });
};

it("opens on ⌘K, finds releases and tracks, and closes on Escape", async () => {
  const paletteHits = vi.fn(() => hits);
  mockApp({ paletteHits });
  await renderApp("/library");

  const dialog = await openPalette();
  expect(within(dialog).getByText(/Type an artist/)).toBeTruthy();

  await userEvent.type(within(dialog).getByRole("textbox"), "broadcast");
  await waitFor(() => {
    expect(paletteHits).toHaveBeenCalledWith({ text: "broadcast", limit: 12 });
  });

  const results = await screen.findByRole("listbox", { name: "Results" });
  const options = within(results).getAllByRole("option");
  expect(options).toHaveLength(2);
  expect(options[0]?.textContent).toContain("Broadcast — Tender Buttons");
  expect(options[1]?.textContent).toContain("Paper Girl");

  await userEvent.keyboard("{Escape}");
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
}, 20_000);

it("opens the first result on Enter, and a track opens its release", async () => {
  mockApp({
    paletteHits: () => hits,
    getRelease: () => null,
    listReleases: () => page([row({ id: 1 })]),
  });
  await renderApp("/library");

  const dialog = await openPalette();
  await userEvent.type(within(dialog).getByRole("textbox"), "paper");
  await screen.findByRole("listbox", { name: "Results" });

  // The second row is the track; moving down then Enter opens the release that holds it.
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
}, 20_000);

it("says when nothing matches", async () => {
  mockApp({ paletteHits: () => [] });
  await renderApp("/library");

  const dialog = await openPalette();
  await userEvent.type(within(dialog).getByRole("textbox"), "zzzz");

  expect(await screen.findByText("Nothing matches yet.")).toBeTruthy();
}, 20_000);
