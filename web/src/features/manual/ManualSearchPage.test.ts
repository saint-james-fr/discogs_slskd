import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { mockApp, renderApp } from "@/app/testing";
import type { CatalogDto, LookupDto, MatchDto, SuggestionDto } from "@/shared/ipc";

import { resetManualState } from "./manual-store";

const suggestion = (overrides: Partial<SuggestionDto> = {}): SuggestionDto => ({
  rank: 1,
  peer: "flac-full",
  directory: "Music\\Broadcast\\Tender Buttons",
  name: "Tender Buttons",
  tier: "flac",
  check: "clean",
  files: 3,
  flaggedFiles: 0,
  covered: null,
  coverage: [],
  renumbered: false,
  tracks: [
    { position: "1", title: "Paper Girl", durationSeconds: 220 },
    { position: "2", title: "Microscopic", durationSeconds: 200 },
    { position: "3", title: "Black Cat", durationSeconds: 180 },
  ],
  ...overrides,
});

const catalog = (overrides: Partial<CatalogDto> = {}): CatalogDto => ({
  discogs: 2001,
  artist: "Broadcast",
  title: "Tender Buttons",
  year: 2005,
  label: "Warp",
  catalogNumber: "WARP 123",
  format: "2×LP",
  thumbUrl: null,
  tracks: [
    { position: "1", title: "Paper Girl", durationSeconds: 220 },
    { position: "2", title: "Microscopic", durationSeconds: 200 },
    { position: "3", title: "Black Cat", durationSeconds: 180 },
  ],
  ...overrides,
});

const lookup = (overrides: Partial<LookupDto> = {}): LookupDto => ({
  searchId: 99,
  query: "Broadcast Tender Buttons",
  catalog: null,
  suggestions: [suggestion()],
  hidden: 0,
  peers: 1,
  files: 9,
  ...overrides,
});

const match = (overrides: Partial<MatchDto> = {}): MatchDto => ({
  discogs: 2001,
  artist: "Broadcast",
  title: "Tender Buttons",
  year: 2005,
  label: "Warp",
  format: "2×LP",
  catalogNumber: "WARP 123",
  thumbUrl: null,
  ...overrides,
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

const search = async () => {
  await userEvent.type(await screen.findByRole("textbox", { name: "Artist" }), "Broadcast");
  await userEvent.type(screen.getByRole("textbox", { name: "Release title" }), "Tender Buttons");
  await userEvent.click(screen.getByRole("button", { name: "Search" }));
};

beforeEach(() => {
  resetManualState();
});

it("searches with the three fields and no mode switch", async () => {
  const lookupSoulseek = vi.fn(() => lookup());
  mockApp({ lookupSoulseek });
  await renderApp("/search");

  expect(screen.queryByRole("radio", { name: "Track" })).toBeNull();
  expect(screen.queryByRole("radio", { name: "Release" })).toBeNull();

  await search();

  expect(lookupSoulseek).toHaveBeenCalledWith({
    requestId: expect.any(String) as string,
    artist: "Broadcast",
    title: "Tender Buttons",
    track: "",
    discogsRelease: null,
  });
});

it("shows the answer as a folder with its format and a Download, not an internal badge", async () => {
  mockApp({ lookupSoulseek: () => lookup() });
  await renderApp("/search");
  await search();

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  expect(within(results).getByText("Tender Buttons")).toBeTruthy();
  expect(within(results).getByText("FLAC")).toBeTruthy();
  expect(within(results).getByRole("button", { name: /^Download/ })).toBeTruthy();

  // The vocabulary and the noise the report called out.
  expect(within(results).queryByRole("button", { name: "This one" })).toBeNull();
  expect(within(results).queryByText("Sound")).toBeNull();
  expect(within(results).queryByText(/may be short/)).toBeNull();
  expect(screen.queryByText(/answers? for/)).toBeNull();
  expect(screen.queryByText(/hidden by the size check/)).toBeNull();
});

it("names the track field in the search and finds one file inside the album", async () => {
  const lookupSoulseek = vi.fn(() => lookup({ suggestions: [suggestion({ files: 1 })] }));
  mockApp({ lookupSoulseek });
  await renderApp("/search");

  await userEvent.type(await screen.findByRole("textbox", { name: "Artist" }), "Broadcast");
  await userEvent.type(screen.getByRole("textbox", { name: "Track" }), "Paper Girl");
  await userEvent.click(screen.getByRole("button", { name: "Search" }));

  expect(lookupSoulseek).toHaveBeenCalledWith({
    requestId: expect.any(String) as string,
    artist: "Broadcast",
    title: "",
    track: "Paper Girl",
    discogsRelease: null,
  });
});

it("expands a folder to its tracklist and takes one track from it", async () => {
  const downloadSuggestion = vi.fn(() => 7);
  mockApp({
    lookupSoulseek: () =>
      lookup({
        catalog: catalog(),
        suggestions: [suggestion({ covered: 2, coverage: [true, true, false], tracks: [] })],
      }),
    downloadSuggestion,
  });
  await renderApp("/search");
  await search();

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  expect(within(results).getByText("2 of 3 tracks")).toBeTruthy();
  expect(within(results).getByRole("img", { name: "1 track missing" })).toBeTruthy();

  await userEvent.click(within(results).getByRole("button", { name: "Show the tracklist" }));

  expect(within(results).getByText("Music\\Broadcast\\Tender Buttons")).toBeTruthy();
  expect(within(results).getByText("Paper Girl")).toBeTruthy();
  expect(within(results).getByText("Black Cat")).toBeTruthy();
  expect(within(results).getAllByRole("img", { name: "Found in this folder" }).length).toBe(2);
  expect(within(results).getByRole("img", { name: "Missing from this folder" })).toBeTruthy();
  expect(within(results).queryByRole("button", { name: "Download all tracks" })).toBeNull();

  await userEvent.click(within(results).getByRole("button", { name: "Download Microscopic" }));

  expect(downloadSuggestion).toHaveBeenCalledWith({
    searchId: 99,
    rank: 1,
    positions: ["2"],
  });
});

it("downloads a whole folder and lets another start while the first is still starting", async () => {
  const first = deferred<number>();
  const secondDownload = deferred<number>();
  const downloadSuggestion = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(secondDownload.promise);
  mockApp({
    lookupSoulseek: () =>
      lookup({
        suggestions: [
          suggestion({ rank: 1, name: "Tender Buttons" }),
          suggestion({
            rank: 2,
            peer: "mp3-busy",
            name: "Tender Buttons [mp3]",
            tier: "mp3_320",
          }),
        ],
      }),
    downloadSuggestion,
  });
  await renderApp("/search");
  await search();

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  const [firstRow, secondRow] = within(results).getAllByRole("listitem");
  if (firstRow === undefined || secondRow === undefined) {
    throw new Error("expected two folder rows");
  }
  await userEvent.click(within(firstRow).getByRole("button", { name: /^Download/ }));

  expect(within(firstRow).getByRole("button", { name: "Starting" })).toBeTruthy();
  // The first click must not lock the page: a second folder is still downloadable.
  const next = within(secondRow).getByRole("button", { name: /^Download/ });
  expect(next.hasAttribute("disabled")).toBe(false);
  await userEvent.click(next);
  expect(downloadSuggestion).toHaveBeenCalledTimes(2);

  first.resolve(7);
  expect(await screen.findByText(/Download started for Tender Buttons/)).toBeTruthy();
  expect(within(firstRow).getByRole("link", { name: "Open release" })).toBeTruthy();
});

it("keeps the results when the page is left and reopened", async () => {
  const lookupSoulseek = vi.fn(() => lookup());
  mockApp({ lookupSoulseek });
  const { router } = await renderApp("/search");
  await search();
  await screen.findByRole("list", { name: "Soulseek results" });

  await router.push("/library");
  await router.push("/search");

  expect(await screen.findByRole("list", { name: "Soulseek results" })).toBeTruthy();
  expect(screen.getByText("Tender Buttons")).toBeTruthy();
  expect(lookupSoulseek).toHaveBeenCalledTimes(1);
});

it("links a Discogs release from the autocomplete and searches against its tracklist", async () => {
  const lookupSoulseek = vi.fn(() => lookup({ catalog: catalog() }));
  mockApp({ lookupSoulseek, searchDiscogs: () => [match()] });
  await renderApp("/search");

  await userEvent.type(await screen.findByRole("textbox", { name: "Artist" }), "Broadcast");
  await userEvent.type(screen.getByRole("textbox", { name: "Release title" }), "Tender");

  const hits = await screen.findByRole("listbox", { name: "Discogs releases" });
  await userEvent.click(within(hits).getByRole("option", { name: /Broadcast — Tender Buttons/ }));

  expect(screen.getByText(/Broadcast — Tender Buttons/)).toBeTruthy();
  expect(screen.getByText(/2005 · Warp · WARP 123 · 2×LP/)).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Search" }));

  expect(lookupSoulseek).toHaveBeenCalledWith({
    requestId: expect.any(String) as string,
    artist: "Broadcast",
    title: "Tender Buttons",
    track: "",
    discogsRelease: 2001,
  });
});

it("shows a progress bar only until the first results arrive", async () => {
  const answer = deferred<LookupDto>();
  mockApp({ lookupSoulseek: () => answer.promise });
  await renderApp("/search");

  await userEvent.type(await screen.findByRole("textbox", { name: "Artist" }), "Broadcast");
  await userEvent.click(screen.getByRole("button", { name: "Search" }));

  expect(await screen.findByRole("progressbar", { name: "Searching Soulseek" })).toBeTruthy();

  answer.resolve(lookup());
  await screen.findByRole("list", { name: "Soulseek results" });
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("says nothing found without the internal size-check count", async () => {
  mockApp({ lookupSoulseek: () => lookup({ suggestions: [], hidden: 2 }) });
  await renderApp("/search");
  await search();

  expect(await screen.findByRole("heading", { name: "Nothing found" })).toBeTruthy();
  expect(screen.queryByText(/hidden by the size check/)).toBeNull();
});

it("marks a complete folder with a quiet check, not a pill", async () => {
  mockApp({
    lookupSoulseek: () =>
      lookup({
        catalog: catalog(),
        suggestions: [suggestion({ covered: 3, coverage: [true, true, true] })],
      }),
  });
  await renderApp("/search");
  await search();

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  expect(within(results).getByText("3 of 3 tracks")).toBeTruthy();
  expect(within(results).getByRole("img", { name: "All tracks present" })).toBeTruthy();
  expect(within(results).queryByText("Sound")).toBeNull();
});

it("opens the tracklist from anywhere on the row, not just the chevron", async () => {
  mockApp({
    lookupSoulseek: () =>
      lookup({
        catalog: catalog(),
        suggestions: [suggestion({ covered: 3, coverage: [true, true, true] })],
      }),
  });
  await renderApp("/search");
  await search();

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  const [row] = within(results).getAllByRole("listitem");
  if (row === undefined) {
    throw new Error("expected a result row");
  }
  await userEvent.click(within(row).getByText("flac-full"));

  expect(await within(results).findByText("Paper Girl")).toBeTruthy();
});

it("has no cross on the Discogs card: editing or Clear is the way out", async () => {
  mockApp({ searchDiscogs: () => [match()] });
  await renderApp("/search");

  await userEvent.type(await screen.findByRole("textbox", { name: "Artist" }), "Broadcast");
  await userEvent.type(screen.getByRole("textbox", { name: "Release title" }), "Tender");
  const hits = await screen.findByRole("listbox", { name: "Discogs releases" });
  await userEvent.click(within(hits).getByRole("option", { name: /Broadcast — Tender Buttons/ }));

  expect(screen.getByText(/Broadcast — Tender Buttons/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Remove the Discogs link" })).toBeNull();
});

it("clears the fields and the results from the page title", async () => {
  mockApp({ lookupSoulseek: () => lookup() });
  await renderApp("/search");

  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  await search();
  await screen.findByRole("list", { name: "Soulseek results" });

  await userEvent.click(screen.getByRole("button", { name: "Clear" }));

  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Artist" }).value).toBe("");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Release title" }).value).toBe("");
  expect(screen.queryByRole("list", { name: "Soulseek results" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
});

it("says when Soulseek did not answer at all", async () => {
  mockApp({
    lookupSoulseek: () => lookup({ suggestions: [], peers: 0, files: 0 }),
  });
  await renderApp("/search");
  await search();

  expect(await screen.findByText(/Soulseek didn't answer/)).toBeTruthy();
});

it("says when peers answered but none held a matching folder", async () => {
  mockApp({
    lookupSoulseek: () => lookup({ suggestions: [], peers: 7, files: 420 }),
  });
  await renderApp("/search");
  await search();

  expect(await screen.findByText(/7 peers answered, but none held a folder/)).toBeTruthy();
});

it("says when a narrower query had to be used", async () => {
  mockApp({ lookupSoulseek: () => lookup({ query: "*roadcast Tender Buttons" }) });
  await renderApp("/search");
  await search();

  expect(
    await screen.findByText(
      /Soulseek blocks some search phrases, so it retried as “\*roadcast Tender Buttons”/,
    ),
  ).toBeTruthy();
});

it("shows the reason a folder was refused, not a bare failure", async () => {
  const downloadSuggestion = vi.fn(() =>
    Promise.reject(
      new Error(
        'cannot download: the file for track "1" is not a confident match (the length is more than 5 s off)',
      ),
    ),
  );
  mockApp({
    lookupSoulseek: () =>
      lookup({ suggestions: [suggestion({ name: "Le Knight Club - Crydamoure- Waves I" })] }),
    downloadSuggestion,
  });
  await renderApp("/search");
  await search();

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  await userEvent.click(within(results).getByRole("button", { name: /^Download/ }));

  const note = await within(results).findByRole("alert");
  expect(note.textContent).toContain("the length is more than 5 s off");
});

it("warns when a folder's files share a track number and were numbered by file order", async () => {
  mockApp({
    lookupSoulseek: () =>
      lookup({
        suggestions: [
          suggestion({ name: "Two discs in one folder", renumbered: true }),
          suggestion({ rank: 2, name: "Tidy folder" }),
        ],
      }),
  });
  await renderApp("/search");
  await search();

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  expect(within(results).getAllByText("Numbered by file order")).toHaveLength(1);
});

it("lets the user take a folder anyway after a length refusal", async () => {
  const downloadSuggestion = vi.fn(() =>
    Promise.reject(
      new Error(
        'cannot download: the file for track "1" is not a confident match (the length is more than 5 s off)',
      ),
    ),
  );
  const downloadSuggestionUnverified = vi.fn(() => 7);
  mockApp({
    lookupSoulseek: () => lookup({ suggestions: [suggestion({ name: "Clair Obscur OST" })] }),
    downloadSuggestion,
    downloadSuggestionUnverified,
  });
  await renderApp("/search");
  await search();

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  await userEvent.click(within(results).getByRole("button", { name: /^Download$/ }));
  await userEvent.click(await within(results).findByRole("button", { name: "Download anyway" }));

  await waitFor(() => {
    expect(downloadSuggestionUnverified).toHaveBeenCalledTimes(1);
  });
  expect(await within(results).findByText(/Download started for “Clair Obscur OST”/)).toBeTruthy();
  expect(within(results).queryByRole("button", { name: "Download anyway" })).toBeNull();
});

it("does not offer to overrule a refusal that has no file to take", async () => {
  mockApp({
    lookupSoulseek: () => lookup({ suggestions: [suggestion({ name: "Waves I" })] }),
    downloadSuggestion: () => Promise.reject(new Error('cannot download: no source folder holds track "2"')),
  });
  await renderApp("/search");
  await search();

  const results = await screen.findByRole("list", { name: "Soulseek results" });
  await userEvent.click(within(results).getByRole("button", { name: /^Download/ }));

  expect((await within(results).findByRole("alert")).textContent).toContain("no source folder");
  expect(within(results).queryByRole("button", { name: "Download anyway" })).toBeNull();
});

it("runs a row's manual search on arrival and drops the query", async () => {
  const lookupSoulseek = vi.fn(() => lookup());
  mockApp({ lookupSoulseek });
  const { router } = await renderApp("/search?artist=Broadcast&track=Paper%20Girl&run=1");

  await waitFor(() => {
    expect(lookupSoulseek).toHaveBeenCalledWith({
      requestId: expect.any(String) as string,
      artist: "Broadcast",
      title: "",
      track: "Paper Girl",
      discogsRelease: null,
    });
  });
  await waitFor(() => {
    expect(router.currentRoute.value.fullPath).toBe("/search");
  });
});

it("fills the fields from a link without running unless asked", async () => {
  const lookupSoulseek = vi.fn(() => lookup());
  mockApp({ lookupSoulseek });
  await renderApp("/search?artist=Broadcast&track=Paper%20Girl");

  const artist = await screen.findByRole<HTMLInputElement>("textbox", { name: "Artist" });
  expect(artist.value).toBe("Broadcast");
  expect(lookupSoulseek).not.toHaveBeenCalled();
});
