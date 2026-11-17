import { VueQueryPlugin } from "@tanstack/vue-query";
import { render, screen } from "@testing-library/vue";
import { expect, it } from "vitest";

import { bridgeNotices } from "@/app/notices";
import { createQueryClient } from "@/app/queries";
import { events, type ReleasePage, type ReleaseRow } from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";

import LibraryList from "./LibraryList.vue";

const row = (overrides: Partial<ReleaseRow>): ReleaseRow => ({
  id: 1,
  artist: "Broadcast",
  title: "Tender Buttons",
  year: 2005,
  thumbUrl: null,
  scope: "collection",
  status: "not_hunted",
  wanted: 3,
  filed: 0,
  ...overrides,
});

const page = (rows: ReleaseRow[]): ReleasePage => ({
  rows,
  total: rows.length,
  facets: { scopes: [], statuses: [], genres: [], decades: [] },
});

const renderLibrary = async () => {
  const queryClient = createQueryClient();
  const unlisten = await bridgeNotices(queryClient);
  render(LibraryList, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  return unlisten;
};

it("lists releases with their status", async () => {
  mockCommands({ listReleases: () => page([row({})]) });
  const unlisten = await renderLibrary();

  expect(await screen.findByRole("cell", { name: "Tender Buttons" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "Not hunted" })).toBeTruthy();
  unlisten();
});

it("is a named region that reads as busy while the list loads", async () => {
  mockCommands({ listReleases: () => new Promise<never>(() => undefined) });
  const unlisten = await renderLibrary();

  const region = screen.getByRole("region", { name: "Library" });
  expect(region.getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByRole("table")).toBeNull();
  unlisten();
});

it("alerts when the store does not answer", async () => {
  mockCommands({
    listReleases: () => {
      throw new Error("store closed");
    },
  });
  const unlisten = await renderLibrary();

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Could not load the library");
  expect(screen.getByRole("region", { name: "Library" }).getAttribute("aria-busy")).toBe("false");
  unlisten();
});

it("says so when there are no releases yet", async () => {
  mockCommands({ listReleases: () => page([]) });
  const unlisten = await renderLibrary();

  expect(await screen.findByRole("heading", { name: "No releases yet" })).toBeTruthy();
  unlisten();
});

it("refreshes when the backend announces a change", async () => {
  let releases = [row({})];
  mockCommands({ listReleases: () => page(releases) });
  const unlisten = await renderLibrary();
  await screen.findByRole("cell", { name: "Not hunted" });

  releases = [row({ status: "hunting" })];
  await events.notice.emit({ kind: "release_changed", release: 1 });

  expect(await screen.findByRole("cell", { name: "Hunting" })).toBeTruthy();
  unlisten();
});
