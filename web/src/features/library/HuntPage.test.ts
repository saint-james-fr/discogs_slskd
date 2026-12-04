import { screen, waitFor, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { mockApp, onboarded, page, renderApp, row } from "@/app/testing";

it("lists the three hunt states", async () => {
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => {
      return {
        ...page([row({ id: 1, status: "hunting", hunting: true })], 2),
        facets: {
          ...page([row()]).facets,
          statuses: [
            { value: "hunting", count: 1 },
            { value: "candidates_found", count: 1 },
          ],
        },
      };
    },
  });
  const { router } = await renderApp("/hunts/hunting");

  expect(await screen.findByRole("heading", { name: "Active hunts" })).toBeTruthy();
  await screen.findByRole("link", { name: /Tender Buttons/ });
  const tabs = within(screen.getByRole("navigation", { name: "Hunt state" }));
  expect(tabs.getByRole("link", { name: /Hunting/ })).toBeTruthy();
  expect(tabs.getByRole("link", { name: /Sources found/ })).toBeTruthy();
  expect(tabs.getByRole("link", { name: /All green/ })).toBeTruthy();
  expect(tabs.queryByRole("link", { name: /Never hunted/ })).toBeNull();
  await userEvent.click(tabs.getByRole("link", { name: /Sources found/ }));
  await waitFor(() => {
    expect(router.currentRoute.value.params.status).toBe("candidates_found");
  });
});

it("lands on sources found, so the page opens on results", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([], 0) });
  await renderApp("/hunts");

  expect(await screen.findByRole("heading", { name: "Active hunts" })).toBeTruthy();
  const tabs = within(screen.getByRole("navigation", { name: "Hunt state" }));
  expect(tabs.getByRole("link", { name: /Sources found/ }).getAttribute("aria-current")).toBe("page");
  expect(await screen.findByRole("heading", { name: "No sources waiting" })).toBeTruthy();
});

it("says where a never-hunted release stays", async () => {
  mockApp({ getSettings: () => onboarded, listReleases: () => page([], 0) });
  await renderApp("/hunts/hunting");

  expect(await screen.findByText(/Never hunted and Skipped releases stay in the Library/)).toBeTruthy();
});

it("puts the all-green candidates under the second tab, one hover-click from a download", async () => {
  const downloadBest = vi.fn(() => null);
  const candidates = page([
    row({
      id: 1,
      title: "Tender Buttons",
      status: "candidates_found",
      progress: { filed: 1, found: 4, downloading: 0, remaining: 0, unwanted: 0 },
    }),
    row({
      id: 2,
      title: "Haha Sound",
      status: "candidates_found",
      progress: { filed: 0, found: 3, downloading: 0, remaining: 1, unwanted: 0 },
    }),
  ]);
  mockApp({
    getSettings: () => onboarded,
    listReleases: ({ request }) =>
      request.status === "candidates_found"
        ? {
            ...candidates,
            facets: {
              ...candidates.facets,
              statuses: [
                { value: "candidates_found", count: 2 },
                { value: "hunting", count: 1 },
              ],
            },
          }
        : page([row({ id: 3, title: "The Noise Made by People", status: "hunting", hunting: true })]),
    downloadBest,
  });
  await renderApp("/hunts/all_green");

  // Only the release whose bar is entirely green is here; the one with a track still to find stays in Sources found.
  expect(await screen.findByRole("link", { name: /Tender Buttons/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Haha Sound/ })).toBeNull();

  const tabs = within(screen.getByRole("navigation", { name: "Hunt state" })).getAllByRole("link");
  expect(tabs.map((tab) => tab.textContent.replace(/\s+/g, ""))).toEqual([
    "Sourcesfound2",
    "Allgreen1",
    "Hunting1",
  ]);

  // The row's Download appears on hover; the button is the end-of-row verb.
  await userEvent.click(screen.getByRole("button", { name: "Download" }));
  expect(downloadBest).toHaveBeenCalledWith({ releaseId: 1 });
});

it("acknowledges a download before the command answers, and puts the row back when it fails", async () => {
  let fail: (error: unknown) => void = () => undefined;
  const answer = new Promise<null>((_, reject) => {
    fail = reject;
  });
  const candidates = page([
    row({
      id: 1,
      title: "Tender Buttons",
      status: "candidates_found",
      progress: { filed: 1, found: 4, downloading: 0, remaining: 0, unwanted: 0 },
    }),
  ]);
  mockApp({
    getSettings: () => onboarded,
    listReleases: () => candidates,
    downloadBest: () => answer,
  });
  await renderApp("/hunts/all_green");

  const button = await screen.findByRole("button", { name: "Download" });
  await userEvent.click(button);

  // The click lands in the cache: the row is Downloading and gone from All green before the command answers.
  expect(screen.queryByRole("link", { name: /Tender Buttons/ })).toBeNull();
  expect(await screen.findByRole("heading", { name: "Nothing is all green" })).toBeTruthy();

  fail(new Error("No source is holding that album any more."));

  expect(await screen.findByText(/Could not download Broadcast — Tender Buttons/)).toBeTruthy();
  expect(await screen.findByRole("link", { name: /Tender Buttons/ })).toBeTruthy();
});
