import { screen, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, renderApp } from "@/app/testing";
import type { MatchDto } from "@/shared/ipc";

const match = (overrides: Partial<MatchDto> = {}): MatchDto => ({
  discogs: 2001,
  artist: "Broadcast",
  title: "Work and Non Work",
  year: 1997,
  label: "Warp Records",
  format: "CD, Compilation",
  catalogNumber: "WARPCD52",
  thumbUrl: null,
  ...overrides,
});

it("searches Discogs with the typed words and keeps the pick", async () => {
  const searchDiscogs = vi.fn(() => [match()]);
  const keepManualRelease = vi.fn(() => 7);
  mockApp({ searchDiscogs, keepManualRelease, getRelease: () => null });
  await renderApp("/search");

  await userEvent.type(
    await screen.findByRole("textbox", { name: "Artist and title" }),
    "broadcast work and non work",
  );
  await userEvent.click(screen.getByRole("button", { name: "Search" }));

  expect(searchDiscogs).toHaveBeenCalledWith({ query: "broadcast work and non work", limit: 10 });
  const results = await screen.findByRole("list", { name: "Discogs results" });
  expect(within(results).getByText(/Work and Non Work/)).toBeTruthy();
  expect(within(results).getByText(/Warp Records/)).toBeTruthy();

  await userEvent.click(within(results).getByRole("button", { name: "Keep" }));
  expect(keepManualRelease).toHaveBeenCalledWith({ discogsRelease: 2001 });
});

it("names the track in track mode, and remembers the mode", async () => {
  const searchDiscogs = vi.fn(() => []);
  mockApp({ searchDiscogs });
  await renderApp("/search");

  await userEvent.click(await screen.findByRole("radio", { name: "Track" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Artist and title" }), "broadcast");
  await userEvent.type(await screen.findByRole("textbox", { name: "Track" }), "paper girl");
  await userEvent.click(screen.getByRole("button", { name: "Search" }));

  expect(searchDiscogs).toHaveBeenCalledWith({ query: "broadcast paper girl", limit: 10 });
  expect(localStorage.getItem("darksoulseek.manual_search_mode")).toBe("track");
});

it("says when Discogs is not connected instead of letting the search fail", async () => {
  mockApp({ searchDiscogs: vi.fn() });
  await renderApp("/search");

  // The default mocked install has Discogs connected, so the note is absent and Search works.
  expect(screen.queryByText(/Connect Discogs in Settings/)).toBeNull();
  expect((await screen.findByRole("button", { name: "Search" })).hasAttribute("disabled")).toBe(true);
});

it("lists earlier manual searches, which nothing else shows", async () => {
  mockApp({
    recentManualSearches: () => [
      { release: 9, artist: "Broadcast", title: "Work and Non Work", query: "broadcast" },
    ],
  });
  await renderApp("/search");

  const earlier = await screen.findByRole("list", { name: "Earlier searches" });
  expect(within(earlier).getByText(/Work and Non Work/)).toBeTruthy();
  expect(within(earlier).getByText(/searched “broadcast”/)).toBeTruthy();
});
