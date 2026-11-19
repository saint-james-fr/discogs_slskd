import { screen, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, renderApp } from "@/app/testing";
import type { LookupDto, SuggestionDto } from "@/shared/ipc";

const suggestion = (overrides: Partial<SuggestionDto> = {}): SuggestionDto => ({
  rank: 1,
  peer: "flac-full",
  directory: "Music\\Broadcast\\Tender Buttons",
  name: "Tender Buttons",
  tier: "flac",
  check: "clean",
  files: 3,
  flaggedFiles: 0,
  incomplete: false,
  freeSlot: true,
  tracks: [
    { position: "1", title: "Paper Girl", durationSeconds: 220 },
    { position: "2", title: "Microscopic", durationSeconds: 200 },
  ],
  ...overrides,
});

const lookup = (overrides: Partial<LookupDto> = {}): LookupDto => ({
  query: "broadcast tender buttons",
  suggestions: [suggestion()],
  hidden: 0,
  ...overrides,
});

it("asks Soulseek with the typed words and keeps the pick", async () => {
  const lookupSoulseek = vi.fn(() => lookup());
  const pickSuggestion = vi.fn(() => 7);
  mockApp({
    lookupSoulseek,
    pickSuggestion,
    getRelease: () => null,
    listReleases: () => ({
      rows: [],
      total: 0,
      facets: { scopes: [], statuses: [], genres: [], styles: [], decades: [] },
    }),
  });
  await renderApp("/search");

  await userEvent.type(
    await screen.findByRole("textbox", { name: "Artist and title" }),
    "broadcast tender buttons",
  );
  await userEvent.click(screen.getByRole("button", { name: "Search Soulseek" }));

  expect(lookupSoulseek).toHaveBeenCalledWith({
    words: "broadcast tender buttons",
    mode: "release",
  });
  const results = await screen.findByRole("list", { name: "Soulseek results" });
  expect(within(results).getByText("Tender Buttons")).toBeTruthy();
  expect(within(results).getByText(/flac-full/)).toBeTruthy();
  expect(within(results).getByText(/3 files/)).toBeTruthy();
  expect(within(results).getByText("Sound")).toBeTruthy();

  await userEvent.click(within(results).getByRole("button", { name: "This one" }));
  // The pick is by rank against the same words: a suggestion has no identity of its own.
  expect(pickSuggestion).toHaveBeenCalledWith({
    words: "broadcast tender buttons",
    mode: "release",
    rank: 1,
  });
});

it("says when Soulseek is not ready instead of showing an empty result", async () => {
  mockApp({
    lookupSoulseek: () => {
      throw new Error("Soulseek is not ready: slskd is not answering");
    },
  });
  await renderApp("/search");

  await userEvent.type(await screen.findByRole("textbox", { name: "Artist and title" }), "broadcast");
  await userEvent.click(screen.getByRole("button", { name: "Search Soulseek" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Soulseek is not ready");
});

it("names the track in track mode, and remembers the mode", async () => {
  const lookupSoulseek = vi.fn(() => lookup({ query: "broadcast paper girl" }));
  mockApp({ lookupSoulseek });
  await renderApp("/search");

  await userEvent.click(await screen.findByRole("radio", { name: "Track" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Artist and title" }), "broadcast");
  await userEvent.type(await screen.findByRole("textbox", { name: "Track" }), "paper girl");
  await userEvent.click(screen.getByRole("button", { name: "Search Soulseek" }));

  expect(lookupSoulseek).toHaveBeenCalledWith({ words: "broadcast paper girl", mode: "track" });
  expect(localStorage.getItem("darksoulseek.manual_search_mode")).toBe("track");
});

it("counts what the size check hid, so an empty page can explain itself", async () => {
  mockApp({
    lookupSoulseek: () =>
      lookup({
        query: "broadcast",
        suggestions: [],
        hidden: 2,
      }),
  });
  await renderApp("/search");

  await userEvent.type(await screen.findByRole("textbox", { name: "Artist and title" }), "broadcast");
  await userEvent.click(screen.getByRole("button", { name: "Search Soulseek" }));

  expect(await screen.findByRole("heading", { name: "Nothing found" })).toBeTruthy();
  expect(screen.getByText(/2 hidden by the size check/)).toBeTruthy();
});

it("marks a folder that looks short against the others", async () => {
  mockApp({ lookupSoulseek: () => lookup({ suggestions: [suggestion({ incomplete: true, files: 1 })] }) });
  await renderApp("/search");

  await userEvent.type(await screen.findByRole("textbox", { name: "Artist and title" }), "broadcast");
  await userEvent.click(screen.getByRole("button", { name: "Search Soulseek" }));

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  expect(within(results).getByText(/may be short/)).toBeTruthy();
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
