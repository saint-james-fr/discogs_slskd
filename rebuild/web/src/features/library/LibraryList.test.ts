import { screen, waitFor } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { onboarded, page, renderApp, row } from "@/app/render-app";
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
