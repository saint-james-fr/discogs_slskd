import { screen, waitFor } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { onboarded, page, renderApp, row } from "@/app/testing";
import { events, type ListRequest } from "@/shared/ipc";
import { mockCommands } from "@/shared/ipc/testing";

it("lists releases with their status", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  await renderApp("/library");

  expect(await screen.findByRole("link", { name: "Tender Buttons" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "Not hunted" })).toBeTruthy();
});

it("is a named region that reads as busy while the list loads", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => new Promise<never>(() => undefined) });
  await renderApp("/library");

  const region = await screen.findByRole("region", { name: "Library" });
  expect(region.getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByRole("table")).toBeNull();
});

it("alerts when the store does not answer", async () => {
  mockCommands({
    getSettings: () => onboarded,
    listReleases: () => {
      throw new Error("store closed");
    },
  });
  await renderApp("/library");

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Could not load the library");
  expect(screen.getByRole("region", { name: "Library" }).getAttribute("aria-busy")).toBe("false");
});

it("says so when there are no releases yet, without filters to pick", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => page([]) });
  await renderApp("/library");

  expect(await screen.findByRole("heading", { name: "No releases yet" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Library filters" })).toBeNull();
});

it("refreshes when the backend announces a change", async () => {
  let releases = [row()];
  mockCommands({ getSettings: () => onboarded, listReleases: () => page(releases) });
  await renderApp("/library");
  await screen.findByRole("cell", { name: "Not hunted" });

  releases = [row({ status: "hunting" })];
  await events.notice.emit({ kind: "release_changed", release: 1 });

  expect(await screen.findByRole("cell", { name: "Hunting" })).toBeTruthy();
});

it("offers facet counts and asks for what the user picks", async () => {
  const requests: ListRequest[] = [];
  mockCommands({
    getSettings: () => onboarded,
    listReleases: ({ request }) => {
      requests.push(request);
      return {
        ...page([row()], 3),
        facets: {
          scopes: [
            { value: "collection", count: 2 },
            { value: "wantlist", count: 1 },
          ],
          statuses: [{ value: "hunting", count: 3 }],
          genres: [
            { value: "Jazz", count: 2 },
            { value: "Rock", count: 1 },
          ],
          decades: [{ value: { kind: "unknown" }, count: 3 }],
        },
      };
    },
  });
  await renderApp("/library");

  await userEvent.click(await screen.findByRole("radio", { name: /Wantlist/ }));
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Genre" }), "Jazz (2)");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Decade" }), "Unknown year (3)");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "Newest year");

  await waitFor(() => {
    expect(requests.at(-1)).toMatchObject({
      scope: "wantlist",
      genre: "Jazz",
      decade: { kind: "unknown" },
      sort: "year",
      offset: 0,
    });
  });
  expect(screen.getByRole("radio", { name: /All/ }).textContent).toContain("3");
});

it("keeps the filters in the address, so Back undoes the last one", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  const { router } = await renderApp("/library?status=hunting");

  expect((await screen.findByRole<HTMLSelectElement>("combobox", { name: "Status" })).value).toBe("hunting");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Genre" }), "Electronic (1)");
  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ status: "hunting", genre: "Electronic" });
  });

  router.back();

  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ status: "hunting" });
  });
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Genre" }).value).toBe("");
});

it("pages through a long list", async () => {
  const offsets: number[] = [];
  mockCommands({
    getSettings: () => onboarded,
    listReleases: ({ request }) => {
      offsets.push(request.offset);
      return page([row()], 250);
    },
  });
  const { router } = await renderApp("/library");

  expect(await screen.findByText("1–100 of 250")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Next" }));

  expect(await screen.findByText("101–200 of 250")).toBeTruthy();
  expect(router.currentRoute.value.query).toEqual({ page: "2" });
  expect(offsets.at(-1)).toBe(100);
});

it("offers to clear filters that match nothing", async () => {
  mockCommands({
    getSettings: () => onboarded,
    listReleases: ({ request }) => (request.text ? page([]) : page([row()])),
  });
  const { router } = await renderApp("/library?q=nothing");

  await userEvent.click(await screen.findByRole("button", { name: "Clear filters" }));

  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({});
  });
  expect(await screen.findByRole("link", { name: "Tender Buttons" })).toBeTruthy();
});

it("moves a page past the end to the last page with releases", async () => {
  mockCommands({
    getSettings: () => onboarded,
    listReleases: ({ request }) => (request.offset >= 200 ? page([], 150) : page([row()], 150)),
  });
  const { router } = await renderApp("/library?page=5");

  expect(await screen.findByText("101–150 of 150")).toBeTruthy();
  expect(router.currentRoute.value.query).toEqual({ page: "2" });
});

it("goes back to the first page when a filter changes", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => page([row()], 250) });
  const { router } = await renderApp("/library?page=2");

  await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Genre" }), "Electronic (250)");

  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ genre: "Electronic" });
  });
});

it("keeps a chosen genre or decade selectable when nothing matches it any more", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  await renderApp("/library?genre=Jazz&decade=1960");

  const genre = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Genre" });
  expect(genre.value).toBe("Jazz");
  expect(screen.getByRole("option", { name: "Jazz (0)" })).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Decade" }).value).toBe("1960");
  expect(screen.getByRole("option", { name: "1960s (0)" })).toBeTruthy();
});

it("leaves search terms as typed: no autocorrect, capitals or spellcheck", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  await renderApp("/library");

  const search = await screen.findByRole("searchbox", { name: "Search artists and titles" });
  expect(search.getAttribute("autocorrect")).toBe("off");
  expect(search.getAttribute("autocapitalize")).toBe("off");
  expect(search.getAttribute("spellcheck")).toBe("false");
});

it("keeps the chosen scope visible when nothing matches", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => page([]) });
  await renderApp("/library?scope=wantlist&q=nothing");

  const wantlist = await screen.findByRole("radio", { name: /Wantlist/ });
  expect(wantlist.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("radio", { name: /Collection/ })).toBeTruthy();
  expect(screen.queryByRole("radio", { name: /Other/ })).toBeNull();
});

it("adds one history entry per search, not one per key", async () => {
  mockCommands({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  const { router } = await renderApp("/library?status=hunting");

  await userEvent.type(await screen.findByRole("searchbox", { name: "Search artists and titles" }), "tender");
  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ status: "hunting", q: "tender" });
  });

  router.back();

  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ status: "hunting" });
  });
});

it("reads as busy while a new filter loads over the previous rows", async () => {
  mockCommands({
    getSettings: () => onboarded,
    listReleases: ({ request }) => (request.genre ? new Promise<never>(() => undefined) : page([row()])),
  });
  await renderApp("/library");

  await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Genre" }), "Electronic (1)");

  await waitFor(() => {
    expect(screen.getByRole("region", { name: "Library" }).getAttribute("aria-busy")).toBe("true");
  });
  expect(screen.getByRole("link", { name: "Tender Buttons" })).toBeTruthy();
});
