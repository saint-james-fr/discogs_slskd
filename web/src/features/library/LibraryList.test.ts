import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, onboarded, page, renderApp, row } from "@/app/testing";
import { events, type ListRequest } from "@/shared/ipc";

/** The list's rows, each read by its named cells rather than by position. One cell's text is empty when the row
 * does not have it (an action-less row, a state with no detail). */
const cellText = (item: Element, selector: string) => {
  const cell = item.querySelector(selector);
  return cell === null ? "" : cell.textContent.trim();
};

const rows = () => {
  const list = screen.getByRole("list", { name: "Collection" });
  return Array.from(list.querySelectorAll("li")).map((item) => ({
    title: cellText(item, ".rec-title"),
    // The state cell is a pill plus an optional detail line; read them apart so "Hunting" and "Search queued"
    // can't run together into one unreadable string.
    pill: cellText(item, ".state .state-line"),
    detail: cellText(item, ".state .state-detail"),
    action: cellText(item, ".act button"),
  }));
};

it("lists releases with their status", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  await renderApp("/library");

  expect(await screen.findByRole("link", { name: /Tender Buttons/ })).toBeTruthy();
  expect(rows()).toEqual([
    {
      title: "Broadcast — Tender Buttons",
      pill: "Never hunted",
      detail: "",
      action: "Hunt",
    },
  ]);
});

it("is a named region that reads as busy while the list loads", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => new Promise<never>(() => undefined) });
  await renderApp("/library");

  const region = await screen.findByRole("region", { name: "Collection" });
  expect(region.getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByRole("table")).toBeNull();
});

it("alerts when the store does not answer", async () => {
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => {
      throw new Error("store closed");
    },
  });
  await renderApp("/library");

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Could not load the collection");
  expect(screen.getByRole("region", { name: "Collection" }).getAttribute("aria-busy")).toBe("false");
});

it("says so when there are no releases yet, without filters to pick", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([]) });
  await renderApp("/library");

  expect(await screen.findByRole("heading", { name: "Your collection is empty" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Library filters" })).toBeNull();
});

it("refreshes when the backend announces a change", async () => {
  let releases = [row()];
  mockApp({ getSettings: () => onboarded, listReleases: () => page(releases) });
  await renderApp("/library");
  // Scoped to the rows: "Never hunted" also appears in the status filter.
  await waitFor(() => {
    expect(rows()[0]?.pill).toBe("Never hunted");
  });

  releases = [row({ status: "hunting" })];
  await events.notice.emit({ kind: "release_changed", release: 1 });

  await waitFor(() => {
    expect(rows()[0]?.pill).toBe("Hunting");
  });
});

it("offers one action per row that matches its status", async () => {
  const huntRelease = vi.fn(() => null);
  const downloadBest = vi.fn(() => null);
  mockApp({
    getSettings: () => onboarded,
    listReleases: () =>
      page([
        row({ id: 1, title: "Tender Buttons", status: "not_hunted" }),
        row({ id: 2, title: "Haha Sound", status: "candidates_found", hunting: true }),
        row({ id: 3, title: "The Noise Made by People", status: "complete", filed: 3 }),
        row({ id: 4, title: "Valerie", status: "hunting", hunting: true }),
      ]),
    huntRelease,
    downloadBest,
  });
  await renderApp("/library");

  await screen.findByRole("link", { name: /Haha Sound/ });
  expect(rows().map((release) => release.action)).toEqual(["Hunt", "Download", "", ""]);

  // Scoped to the rows: the rail's own branch heads are buttons too, and "Hunt" is one of them.
  const rowActions = () => within(screen.getByRole("list", { name: "Collection" })).getAllByRole("button");
  const hunt = rowActions().find((button) => button.textContent.trim() === "Hunt");
  expect(hunt).toBeTruthy();
  if (!hunt) {
    return;
  }
  await userEvent.click(hunt);
  expect(huntRelease).toHaveBeenCalledWith({ releaseId: 1 });

  await userEvent.click(screen.getByRole("button", { name: "Download" }));
  expect(downloadBest).toHaveBeenCalledWith({ releaseId: 2 });
});

it("acknowledges a download before it answers and puts the row back on a refusal", async () => {
  let refuse: (error: unknown) => void = () => undefined;
  const answer = new Promise<null>((_, reject) => {
    refuse = reject;
  });
  mockApp({
    getSettings: () => onboarded,
    listReleases: ({ request }) =>
      request.limit === 0
        ? page([], 0)
        : page([row({ id: 2, title: "Haha Sound", status: "candidates_found" })]),
    downloadBest: () => answer,
  });
  await renderApp("/library");
  await screen.findByRole("link", { name: /Haha Sound/ });
  expect(rows()[0]?.pill).toBe("Sources found");

  await userEvent.click(screen.getByRole("button", { name: "Download" }));
  expect(rows()[0]?.pill).toBe("Downloading");
  expect(rows()[0]?.action).toBe("");

  refuse(new Error("nothing left to take"));

  expect(await screen.findByText(/Could not download Broadcast — Haha Sound/)).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Download" })).toBeTruthy();
});

it("unskips a skipped release instead of hunting it", async () => {
  const unskipRelease = vi.fn(() => null);
  const huntRelease = vi.fn(() => null);
  const huntSelected = vi.fn(() => 1);
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => page([row({ id: 4, title: "Dots and Loops", status: "nothing_wanted", wanted: 0 })]),
    unskipRelease,
    huntRelease,
    huntSelected,
  });
  await renderApp("/library");

  await screen.findByRole("link", { name: /Dots and Loops/ });
  expect(rows()[0]?.action).toBe("Unskip");

  const rowButtons = () => within(screen.getByRole("list", { name: "Collection" })).getAllByRole("button");
  const rowUnskip = rowButtons().find((button) => button.textContent.trim() === "Unskip");
  expect(rowUnskip).toBeTruthy();
  if (rowUnskip) {
    await userEvent.click(rowUnskip);
    expect(unskipRelease).toHaveBeenCalledWith({ releaseId: 4 });
  }
  expect(huntRelease).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("checkbox", { name: "Select Broadcast — Dots and Loops" }));
  expect(screen.getByRole("button", { name: "Hunt selected" })).toHaveProperty("disabled", true);
  expect(huntSelected).not.toHaveBeenCalled();
});

it("offers facet counts and asks for what the user picks", async () => {
  const requests: ListRequest[] = [];
  mockApp({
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
          styles: [{ value: "Bop", count: 2 }],
          decades: [{ value: { kind: "unknown" }, count: 3 }],
        },
      };
    },
  });
  await renderApp("/library");

  await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Genre" }), "Jazz (2)");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Decade" }), "Unknown year (3)");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "Year (newest)");

  await waitFor(() => {
    expect(requests.at(-1)).toMatchObject({
      scope: "collection",
      genre: "Jazz",
      decade: { kind: "unknown" },
      sort: "year",
      offset: 0,
    });
  });
  // The tabs are links to the same list in another state, so Back undoes a status like it undoes a genre.
  expect(screen.getByRole("link", { name: /^All/ }).textContent).toContain("3");
});

it("carries the sort direction in the one order control, with no separate flip button", async () => {
  const requests: ListRequest[] = [];
  mockApp({
    getSettings: () => onboarded,
    listReleases: ({ request }) => {
      requests.push(request);
      return page([row()]);
    },
  });
  await renderApp("/library");

  const sortBy = await screen.findByRole("combobox", { name: "Sort by" });
  expect(screen.queryByRole("button", { name: /Ascending|Descending/ })).toBeNull();

  await userEvent.selectOptions(sortBy, "Year (oldest)");

  await waitFor(() => {
    expect(requests.at(-1)).toMatchObject({ sort: "year_asc" });
    expect(sortBy).toHaveProperty("value", "year:asc");
  });
});

/** The scope is the page, so the list carries no scope switch: the rail is where you go to another list. */
it("is the Collection alone, with no scope filter", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  await renderApp("/library");

  expect(await screen.findByRole("heading", { name: "Collection" })).toBeTruthy();
  expect(screen.queryByRole("radio", { name: /Wantlist/ })).toBeNull();
  expect(screen.queryByRole("radio", { name: /Other/ })).toBeNull();
});

it("hunts all never-hunted releases only after a second confirmation", async () => {
  const huntMatching = vi.fn(() => 4);
  const base = page([row()], 4);
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => ({
      ...base,
      facets: {
        ...base.facets,
        statuses: [{ value: "not_hunted", count: 4 }],
      },
    }),
    huntMatching,
  });
  await renderApp("/library?status=not_hunted");
  await screen.findByRole("link", { name: /Tender Buttons/ });

  await userEvent.click(screen.getByRole("button", { name: "Hunt all 4" }));
  expect(huntMatching).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Hunt all 4?" }));
  const expected: ListRequest = {
    scope: "collection",
    status: "not_hunted",
    incomplete: false,
    genre: null,
    style: null,
    decade: null,
    letter: null,
    text: null,
    sort: "artist",
    offset: 0,
    limit: 100,
  };
  expect(huntMatching).toHaveBeenCalledWith({ request: expected });
  expect(await screen.findByText("Started 4 hunts.")).toBeTruthy();
});

it("offers ownership tabs, not background-job tabs", async () => {
  const requests: ListRequest[] = [];
  const base = page([row()], 6);
  mockApp({
    getSettings: () => onboarded,
    listReleases: ({ request }) => {
      requests.push(request);
      return {
        ...base,
        facets: {
          ...base.facets,
          statuses: [
            { value: "complete", count: 2 },
            { value: "not_hunted", count: 1 },
            { value: "nothing_wanted", count: 1 },
            { value: "no_tracks", count: 1 },
            { value: "hunting", count: 1 },
          ],
        },
      };
    },
  });
  await renderApp("/library");
  await screen.findByRole("link", { name: /Tender Buttons/ });
  const tabs = within(screen.getByRole("navigation", { name: "Library" }));

  for (const name of ["All", "Complete", "Incomplete", "Never hunted", "Skipped", "No tracklist"]) {
    expect(tabs.getByRole("link", { name: new RegExp(`^${name}`) })).toBeTruthy();
  }
  expect(tabs.queryByRole("link", { name: /^Hunting/ })).toBeNull();
  expect(tabs.queryByRole("link", { name: /^Downloading/ })).toBeNull();

  await userEvent.click(tabs.getByRole("link", { name: /^Incomplete/ }));
  await waitFor(() => {
    expect(requests.at(-1)?.incomplete).toBe(true);
    expect(requests.at(-1)?.status).toBeNull();
  });
});

it("keeps the filters in the address, so Back undoes the last one", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  const { router } = await renderApp("/library?status=complete");

  // Ownership is a tab row, not a dropdown: the chosen one is the current page.
  expect((await screen.findByRole("link", { name: /Complete/ })).getAttribute("aria-current")).toBe("page");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Genre" }), "Electronic (1)");
  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ status: "complete", genre: "Electronic" });
  });

  router.back();

  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ status: "complete" });
  });
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Genre" }).value).toBe("");
});

it("pages through a long list", async () => {
  const offsets: number[] = [];
  mockApp({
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

it("disables Clear filters when no filter is narrowing the list", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  await renderApp("/library");

  const clear = await screen.findByRole("button", { name: "Clear filters" });
  expect(clear.hasAttribute("disabled")).toBe(true);
});

it("offers to clear filters that match nothing", async () => {
  mockApp({
    getSettings: () => onboarded,
    listReleases: ({ request }) => (request.text ? page([]) : page([row()])),
  });
  const { router } = await renderApp("/library?q=nothing");

  await userEvent.click(await screen.findByRole("button", { name: "Clear filters" }));

  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({});
  });
  expect(await screen.findByRole("link", { name: /Tender Buttons/ })).toBeTruthy();
});

it("moves a page past the end to the last page with releases", async () => {
  mockApp({
    getSettings: () => onboarded,
    listReleases: ({ request }) => (request.offset >= 200 ? page([], 150) : page([row()], 150)),
  });
  const { router } = await renderApp("/library?page=5");

  expect(await screen.findByText("101–150 of 150")).toBeTruthy();
  expect(router.currentRoute.value.query).toEqual({ page: "2" });
});

it("goes back to the first page when a filter changes", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([row()], 250) });
  const { router } = await renderApp("/library?page=2");

  await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Genre" }), "Electronic (250)");

  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ genre: "Electronic" });
  });
});

it("keeps a chosen genre or decade selectable when nothing matches it any more", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  await renderApp("/library?genre=Jazz&decade=1960");

  const genre = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Genre" });
  expect(genre.value).toBe("Jazz");
  expect(screen.getByRole("option", { name: "Jazz (0)" })).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Decade" }).value).toBe("1960");
  expect(screen.getByRole("option", { name: "1960s (0)" })).toBeTruthy();
});

it("leaves search terms as typed: no autocorrect, capitals or spellcheck", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  await renderApp("/library");

  const search = await screen.findByRole("searchbox", { name: "Search artists and titles" });
  expect(search.getAttribute("autocorrect")).toBe("off");
  expect(search.getAttribute("autocapitalize")).toBe("off");
  expect(search.getAttribute("spellcheck")).toBe("false");
});

/** `/other` is the third list on its own page, the same list in its own scope. */
it("lists Other at its own address, scoped by the page rather than an address filter", async () => {
  const requests: ListRequest[] = [];
  mockApp({
    getSettings: () => onboarded,
    listReleases: ({ request }) => {
      requests.push(request);
      return page([row()]);
    },
  });
  await renderApp("/other");

  expect(await screen.findByRole("heading", { name: "Other" })).toBeTruthy();
  // The page's own scope, sent with the list request: the rail and lane queries ask other things of the same command.
  await waitFor(() => {
    expect(requests.some((request) => request.scope === "other")).toBe(true);
  });
});

it("adds one history entry per search, not one per key", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  const { router } = await renderApp("/library?status=complete");

  await userEvent.type(await screen.findByRole("searchbox", { name: "Search artists and titles" }), "tender");
  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ status: "complete", q: "tender" });
  });

  router.back();

  await waitFor(() => {
    expect(router.currentRoute.value.query).toEqual({ status: "complete" });
  });
});

it("reads as busy while a new filter loads over the previous rows", async () => {
  mockApp({
    getSettings: () => onboarded,
    listReleases: ({ request }) => (request.genre ? new Promise<never>(() => undefined) : page([row()])),
  });
  await renderApp("/library");

  await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Genre" }), "Electronic (1)");

  await waitFor(() => {
    expect(screen.getByRole("region", { name: "Collection" }).getAttribute("aria-busy")).toBe("true");
  });
  expect(screen.getByRole("link", { name: /Tender Buttons/ })).toBeTruthy();
});

it("shows when a release's search waits or runs", async () => {
  mockApp({
    listReleases: () =>
      page([
        row({ id: 1, title: "Tender Buttons", status: "hunting", hunting: true, search: "queued" }),
        row({ id: 2, title: "Haha Sound", status: "hunting", hunting: true, search: "searching" }),
        row({ id: 3, title: "The Noise Made by People", status: "candidates_found", hunting: true }),
      ]),
  });
  await renderApp("/library");

  await screen.findByRole("link", { name: /Haha Sound/ });
  expect(rows().map((release) => [release.pill, release.detail])).toEqual([
    ["Hunting", "Search queued"],
    ["Hunting", "Searching Soulseek…"],
    // The counts are the bar's job now; a candidate row with no live search has nothing left to say in copy.
    ["Sources found", ""],
  ]);
});

it("shows a hunted release's track progress as one labelled bar", async () => {
  mockApp({
    listReleases: () =>
      page([
        row({
          id: 1,
          title: "Tender Buttons",
          status: "hunting",
          hunting: true,
          progress: { filed: 2, found: 4, downloading: 1, remaining: 2, unwanted: 1 },
        }),
      ]),
  });
  await renderApp("/library");

  expect(
    await screen.findByRole("img", {
      name: "2 tracks filed, 4 tracks found, 1 track downloading, 2 tracks to find, 1 track not wanted",
    }),
  ).toBeTruthy();
});

it("does not offer a hunt-at-once action before a selection", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([row()]) });
  await renderApp("/library");

  await screen.findByRole("link", { name: /Tender Buttons/ });
  expect(screen.queryByRole("button", { name: /Hunt all matching/ })).toBeNull();
  expect(screen.queryByRole("group", { name: "Bulk actions" })).toBeNull();
});

it("toggles the list density and remembers it", async () => {
  mockApp({ listReleases: () => page([row({ id: 1 })]) });
  await renderApp("/library");

  const list = () => document.querySelector<HTMLElement>("ul.rows");
  await waitFor(() => {
    expect(list()?.getAttribute("data-density")).toBe("comfortable");
  });

  await userEvent.click(screen.getByRole("radio", { name: "Compact" }));

  // The rows read less: same grammar, less height.
  expect(list()?.getAttribute("data-density")).toBe("compact");
  expect(localStorage.getItem("darksoulseek.list_density")).toBe("compact");

  // And it survives a reload, which is what "remembers it" means.
  const again = await renderApp("/library");
  await waitFor(() => {
    expect(
      again.router.currentRoute.value.name === "library" &&
        document.querySelector<HTMLElement>("ul.rows")?.getAttribute("data-density"),
    ).toBe("compact");
  });
});
