import { screen, waitFor } from "@testing-library/vue";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { mockApp, page, renderApp, row } from "@/app/testing";
import type { LibraryPage, StatusDto } from "@/shared/ipc";

/**
 * The window foot: the one part of the reference's bottom dock that carries over. Selection has its own bar on the page
 * with the checkboxes, so this is only ever about something moving. The count comes from the rail's unscoped facets.
 */
const withTransferring = (count: number): LibraryPage => {
  const base = page([row()]);
  const statuses: { value: StatusDto; count: number }[] = [
    { value: "transferring", count },
    ...base.facets.statuses.filter((facet) => facet.value !== "transferring"),
  ];
  return { ...base, facets: { ...base.facets, statuses } };
};

it("says nothing while nothing is downloading", async () => {
  mockApp({ listReleases: () => page([row()]) });
  await renderApp("/library");

  await screen.findByRole("link", { name: /Tender Buttons/ });
  expect(screen.queryByText(/downloading$/)).toBeNull();
});

it("names the total and takes you to Transfers", async () => {
  mockApp({ listReleases: () => withTransferring(2) });
  const { router } = await renderApp("/library");

  const dock = await screen.findByRole("button", { name: /2 releases are downloading/ });
  // A total, never one release's title: naming the first row made the reference's footer flip on every poll.
  expect(dock.textContent).toContain("Transfers");

  await userEvent.click(dock);
  await waitFor(() => {
    expect(router.currentRoute.value.name).toBe("transfers");
  });
});

it("counts as one release when there is one", async () => {
  mockApp({ listReleases: () => withTransferring(1) });
  await renderApp("/library");

  expect(await screen.findByRole("button", { name: /1 release is downloading/ })).toBeTruthy();
});
