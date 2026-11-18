import { screen, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { mockApp, needsYouEmpty, renderApp } from "@/app/testing";
import type { NeedsYouView } from "@/shared/ipc";

const view = (overrides: Partial<NeedsYouView> = {}): NeedsYouView => ({
  ...needsYouEmpty,
  ...overrides,
});

it("lists each lane that has something, with its count and what it means", async () => {
  mockApp({
    getNeedsYou: () =>
      view({
        rows: [
          {
            release: 1,
            artist: "Broadcast",
            title: "Tender Buttons",
            lanes: [
              { lane: "under_your_floor", track: "A2" },
              { lane: "under_your_floor", track: "B1" },
            ],
          },
          {
            release: 2,
            artist: "Stereolab",
            title: "Dots and Loops",
            lanes: [{ lane: "not_found_yet", track: "A1" }],
          },
        ],
        badge: 2,
        underYourFloor: 2,
        notFoundYet: 1,
      }),
  });
  await renderApp("/needs-you");

  const tabs = await screen.findAllByRole("tab");
  const text = (tab: HTMLElement, selector: string) => {
    const cell = tab.querySelector(selector);
    return cell === null ? "" : cell.textContent.trim();
  };
  expect(tabs.map((tab) => [text(tab, ".pill"), text(tab, ".lane-count")])).toEqual([
    ["Under your floor", "2"],
    ["Not found yet", "1"],
  ]);

  // The first lane with something is open, and it says what it means and which tracks.
  const open = screen.getByRole("tab", { selected: true });
  expect(open.textContent).toContain("Under your floor");
  expect(screen.getByText(/Hunting goes on in the background/)).toBeTruthy();
  const rows = within(screen.getByRole("list", { name: "Under your floor" })).getAllByRole("listitem");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("Broadcast — Tender Buttons");
  expect(rows[0]?.textContent).toContain("2 tracks: A2, B1");
});

it("switches lanes, and says when a lane does not ring the badge", async () => {
  mockApp({
    getNeedsYou: () =>
      view({
        rows: [
          {
            release: 1,
            artist: "Broadcast",
            title: "Tender Buttons",
            lanes: [{ lane: "under_your_floor", track: "A2" }],
          },
          {
            release: 2,
            artist: "Stereolab",
            title: "Dots and Loops",
            lanes: [{ lane: "not_found_yet", track: "A1" }],
          },
        ],
        badge: 1,
        underYourFloor: 1,
        notFoundYet: 1,
      }),
  });
  await renderApp("/needs-you");

  await userEvent.click(await screen.findByRole("tab", { name: /Not found yet/ }));

  expect(screen.getByText(/keeps trying, less and less often/)).toBeTruthy();
  expect(screen.getByText("Not counted in the badge.")).toBeTruthy();
  expect(screen.getByRole("tab", { selected: true }).textContent).toContain("Not found yet");
});

it("shows only the badge count in the header, since that is what asks for a decision", async () => {
  mockApp({
    getNeedsYou: () =>
      view({
        rows: [
          {
            release: 1,
            artist: "Broadcast",
            title: "Tender Buttons",
            lanes: [{ lane: "cant_file", track: null }],
          },
        ],
        badge: 1,
        cantFile: 1,
        notFoundYet: 4,
      }),
  });
  await renderApp("/needs-you");

  await screen.findByText("1 decision");
  expect(screen.getByRole("tab", { name: /Can't file/ })).toBeTruthy();
});

it("says so when nothing needs a person", async () => {
  mockApp({ getNeedsYou: () => needsYouEmpty });
  await renderApp("/needs-you");

  expect(await screen.findByRole("heading", { name: "Nothing needs you" })).toBeTruthy();
  expect(screen.queryAllByRole("tab")).toHaveLength(0);
});
