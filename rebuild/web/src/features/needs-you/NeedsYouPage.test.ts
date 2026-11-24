import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { mockApp, needsYouEmpty, renderApp } from "@/app/testing";
import type { NeedsYouView } from "@/shared/ipc";

const view = (overrides: Partial<NeedsYouView> = {}): NeedsYouView => ({
  ...needsYouEmpty,
  ...overrides,
});

it("keeps the filter line to one row, and says so below it when nothing matches", async () => {
  mockApp({
    getNeedsYou: () =>
      view({
        rows: [
          {
            release: 1,
            artist: "Broadcast",
            title: "Tender Buttons",
            thumbUrl: null,
            lastSearchedAt: null,
            lanes: [{ lane: "under_your_floor", track: "A2" }],
          },
        ],
        badge: 1,
        underYourFloor: 1,
      }),
  });
  await renderApp("/needs-you?lane=under_your_floor");
  await screen.findByRole("heading", { name: "Under your floor" });

  // A filter matching nothing must not squeeze its empty state into the filter line beside the field.
  await userEvent.type(screen.getByRole("searchbox", { name: "Filter by artist or title" }), "buscme");

  const filters = screen.getByRole("group", { name: "Needs you filters" });
  expect(within(filters).queryByText("Nothing matches")).toBeNull();
  expect(await screen.findByText("Nothing matches")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));
  expect(await screen.findByRole("link", { name: /Tender Buttons/ })).toBeTruthy();
});

it("gives each lane its own address, its own title and its own count", async () => {
  mockApp({
    getNeedsYou: () =>
      view({
        rows: [
          {
            release: 1,
            artist: "Broadcast",
            title: "Tender Buttons",
            thumbUrl: null,
            lastSearchedAt: null,
            lanes: [
              { lane: "under_your_floor", track: "A2" },
              { lane: "under_your_floor", track: "B1" },
            ],
          },
          {
            release: 2,
            artist: "Stereolab",
            title: "Dots and Loops",
            thumbUrl: null,
            lastSearchedAt: null,
            lanes: [{ lane: "not_found_yet", track: "A1" }],
          },
        ],
        badge: 2,
        underYourFloor: 2,
        notFoundYet: 1,
      }),
  });
  const { router } = await renderApp("/needs-you");

  // The first lane with work in it is where a bare `/needs-you` lands, and the address says so.
  await waitFor(() => {
    expect(router.currentRoute.value.params.lane).toBe("under_your_floor");
  });
  expect(await screen.findByRole("heading", { name: "Under your floor" })).toBeTruthy();

  const lanes = within(screen.getByRole("navigation", { name: "Lanes" })).getAllByRole("link");
  expect(lanes.map((lane) => lane.textContent.replace(/\s+/g, ""))).toEqual(["Underyourfloor1", "Nosource1"]);
  expect(lanes[0]?.getAttribute("aria-current")).toBe("page");

  // The lane's list names the tracks that put the release there.
  const rows = within(screen.getByRole("list", { name: "Under your floor" })).getAllByRole("listitem");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("Broadcast — Tender Buttons");
  expect(rows[0]?.textContent).toContain("2 tracks: A2, B1");
});

it("opens a named lane straight from the address, and says when it does not ring the badge", async () => {
  mockApp({
    getNeedsYou: () =>
      view({
        rows: [
          {
            release: 1,
            artist: "Broadcast",
            title: "Tender Buttons",
            thumbUrl: null,
            lastSearchedAt: null,
            lanes: [{ lane: "under_your_floor", track: "A2" }],
          },
          {
            release: 2,
            artist: "Stereolab",
            title: "Dots and Loops",
            thumbUrl: null,
            lastSearchedAt: null,
            lanes: [{ lane: "not_found_yet", track: "A1" }],
          },
        ],
        badge: 1,
        underYourFloor: 1,
        notFoundYet: 1,
      }),
  });
  const { router } = await renderApp("/needs-you/not_found_yet");

  // A linked lane is the point: the palette, Help and a bookmark all point at one.
  await waitFor(() => {
    expect(router.currentRoute.value.params.lane).toBe("not_found_yet");
  });
  expect(await screen.findByRole("heading", { name: "No source" })).toBeTruthy();
  // The lane's own explanation, plus the note that this one does not ring the badge.
  const why = await screen.findByText(/keeps trying, less and less often/);
  expect(why.textContent).toContain("Not counted in the badge.");

  // The rail has a leaf for the same lane; this clicks the page's own tab.
  const tabs = within(screen.getByRole("navigation", { name: "Lanes" }));
  await userEvent.click(tabs.getByRole("link", { name: /Under your floor/ }));
  expect(router.currentRoute.value.params.lane).toBe("under_your_floor");
  expect(await screen.findByRole("heading", { name: "Under your floor" })).toBeTruthy();
});

it("gives an empty lane the lane's own words rather than a generic line", async () => {
  mockApp({
    getNeedsYou: () =>
      view({
        rows: [
          {
            release: 1,
            artist: "Broadcast",
            title: "Tender Buttons",
            thumbUrl: null,
            lastSearchedAt: null,
            lanes: [{ lane: "cant_file", track: null }],
          },
        ],
        badge: 1,
        cantFile: 1,
      }),
  });
  await renderApp("/needs-you/contested");

  expect(await screen.findByRole("heading", { name: "Sources disagree" })).toBeTruthy();
  expect(await screen.findByRole("heading", { name: "Nothing to compare" })).toBeTruthy();
  expect(screen.getByText(/No release is waiting on you to choose between two sources/)).toBeTruthy();
});

it("lists a release in the tab that counts it", async () => {
  // The reported bug: "Incomplete tracklist 1" in the tab row, nothing under it. That lane's entry names no track
  // (the reason is the whole album), so the lane must still list the release rather than drop it.
  mockApp({
    getNeedsYou: () =>
      view({
        rows: [
          {
            release: 1,
            artist: "Broadcast",
            title: "Tender Buttons",
            thumbUrl: null,
            lastSearchedAt: null,
            lanes: [{ lane: "incomplete_album", track: null }],
          },
        ],
        badge: 1,
        incompleteAlbum: 1,
      }),
  });
  await renderApp("/needs-you/incomplete_album");

  // Wait for the loaded page: the heading is up while the lane read is still pending, the tabs only after it lands.
  const tabs = within(await screen.findByRole("navigation", { name: "Lanes" })).getAllByRole("link");
  expect(tabs.map((tab) => tab.textContent.replace(/\s+/g, ""))).toEqual(["Incompletetracklist1"]);
  const rows = within(screen.getByRole("list", { name: "Incomplete tracklist" })).getAllByRole("listitem");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("Broadcast — Tender Buttons");
});

it("says so when nothing needs a person", async () => {
  mockApp({ getNeedsYou: () => needsYouEmpty });
  await renderApp("/needs-you");

  expect(await screen.findByRole("heading", { name: "Nothing needs you" })).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "Lanes" })).toBeNull();
});

it("lets the No source lane retry, pause or skip without opening the release", async () => {
  const calls: string[] = [];
  mockApp({
    getNeedsYou: () =>
      view({
        rows: [
          {
            release: 4,
            artist: "Stereolab",
            title: "Dots and Loops",
            thumbUrl: null,
            lastSearchedAt: Date.now() - 60_000,
            lanes: [{ lane: "not_found_yet", track: "A1" }],
          },
        ],
        notFoundYet: 1,
      }),
    searchTrackNow: ({ position }: { position: string }) => {
      calls.push(`hunt ${position}`);
      return null;
    },
    stopHunt: () => {
      calls.push("stop");
      return null;
    },
    skipRelease: () => {
      calls.push("skip");
      return null;
    },
  });
  await renderApp("/needs-you?lane=not_found_yet");

  await userEvent.click(await screen.findByRole("button", { name: "Hunt now" }));
  await userEvent.click(screen.getByRole("button", { name: "Stop" }));
  await userEvent.click(screen.getByRole("button", { name: "Skip" }));

  expect(calls).toEqual(["hunt A1", "stop", "skip"]);
});
