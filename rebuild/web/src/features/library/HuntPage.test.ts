import { screen, within } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { waitFor } from "@testing-library/vue";

import { mockApp, onboarded, page, renderApp, row } from "@/app/testing";

it("lists only the two active hunt states", async () => {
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
